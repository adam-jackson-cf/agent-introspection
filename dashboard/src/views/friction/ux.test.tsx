import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import { Friction, type FrictionTab } from ".";
import {
  buildTargetSlices,
  humanHarnessName,
  niceRateCeiling,
  outcomeDesc,
  pickHarnessCorrectionPockets,
  pickPeakSignalDay,
  rankSearchMatch,
} from "./model";

const FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const REGISTRY: Registry = {
  signals: [
    {
      signal: "intent.corrected",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Correction rate",
      question: "How often did users correct the assistant?",
      unit: "percent",
      formula: "corrected / labelled",
    },
    {
      signal: "intent.friction_target",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Friction target",
      question: "Who or what was the friction aimed at?",
      unit: "percent",
      formula: "target / v2_labelled",
    },
    {
      signal: "intent.frustration",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Frustration",
      question: "How often did users express frustration?",
      unit: "percent",
      formula: "frustrated / labelled",
    },
    {
      signal: "intent.correction_kind",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Correction kind",
      question: "Why did users redirect the assistant?",
      unit: "percent",
      formula: "kind / corrected",
    },
    {
      signal: "friction.interrupt",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Interrupted tasks",
      question: "How often did users interrupt a turn?",
      unit: "percent",
      formula: "interrupted / observed",
    },
    {
      signal: "friction.steer",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Steered tasks",
      question: "How often did users steer mid-turn?",
      unit: "percent",
      formula: "steered / observed",
    },
    {
      signal: "friction.outcome_state",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Outcome state",
      question: "How did tasks end?",
      unit: "percent",
      formula: "outcome / tasks",
    },
    {
      signal: "friction.handoff_intent",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Handoff intent",
      question: "What was the follow-up prompt's intent?",
      unit: "percent",
      formula: "intent / labelled",
    },
  ],
  routes: [],
  support: [
    "intent.corrected",
    "intent.friction_target",
    "intent.frustration",
    "intent.correction_kind",
    "friction.interrupt",
    "friction.steer",
    "friction.outcome_state",
    "friction.handoff_intent",
  ].flatMap((signal) => [
    {
      signal,
      harness: "claude-code",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
    {
      signal,
      harness: "oh-my-pi",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
    {
      signal,
      harness: "antigravity-cli",
      alignment: signal === "friction.steer" ? "not applicable" : "aligned",
      route: "otel",
      note:
        signal === "friction.steer"
          ? "Antigravity CLI does not emit mid-task steers."
          : "",
    },
  ]),
  exclusions: [],
  hidden: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "oh-my-pi", label: "Oh-My-Pi", enabled: 1 },
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
  ],
  enabled_harnesses: ["claude-code", "oh-my-pi", "antigravity-cli"],
} as unknown as Registry;

const CTX: ViewContextValue = {
  registry: REGISTRY,
  minRateN: 20,
  contributions: {},
  filters: FILTERS,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => undefined,
  errors: {},
};

const SAMPLE_DATA: Record<string, Row[]> = {
  trend: [
    {
      trend_state: "episodic_spike",
      window_mode: "calendar",
      recent_rate: 17.1,
      prior_rate: 7.5,
      rate_ratio: 2.29,
      recent_den: 304,
      active_days: 46,
      recent_proactive_gap_rate: 14.5,
      prior_proactive_gap_rate: 52.8,
    },
  ],
  kpi: [
    {
      harness: "",
      tasks: 1951,
      interrupted_tasks: 14,
      interrupt_observed_tasks: 1507,
      interrupted_rate: 0.9,
      steered_tasks: 14,
      steer_observed_tasks: 689,
      steered_rate: 2.0,
      ended_on_failed_tool_tasks: 21,
      ended_on_failed_tool_rate: 1.1,
      corrected_next_tasks: 73,
      corrected_next_den: 307,
      correction_rate: 23.8,
      assistant_correction_next_tasks: 52,
      assistant_correction_den: 307,
      assistant_correction_rate: 16.9,
      proactive_gap_next_tasks: 44,
      proactive_gap_next_den: 307,
      proactive_gap_rate: 14.3,
      frustrated_next_tasks: 20,
      frustrated_rate: 6.5,
    },
    {
      harness: "oh-my-pi",
      tasks: 252,
      assistant_correction_next_tasks: 12,
      assistant_correction_den: 92,
      assistant_correction_rate: 13.0,
    },
    {
      harness: "claude-code",
      tasks: 418,
      assistant_correction_next_tasks: 20,
      assistant_correction_den: 128,
      assistant_correction_rate: 15.6,
    },
    {
      harness: "antigravity-cli",
      tasks: 818,
      assistant_correction_next_tasks: 20,
      assistant_correction_den: 83,
      assistant_correction_rate: 24.1,
    },
    {
      harness: "codex-app-server",
      tasks: 27,
      assistant_correction_next_tasks: 0,
      assistant_correction_den: 4,
      assistant_correction_rate: 0,
    },
  ],
  daily: [
    {
      day: "2026-11-28",
      tasks: 181,
      corrected_next_tasks: 18,
      corrected_next_den: 71,
      assistant_correction_next_tasks: 16,
      assistant_correction_den: 71,
      assistant_correction_rate: 22.5,
      correction_rate: 25.4,
      interrupted_tasks: 5,
      steered_tasks: 6,
      ended_on_failed_tool_tasks: 10,
      frustrated_next_tasks: 3,
    },
    {
      day: "2026-12-03",
      tasks: 174,
      corrected_next_tasks: 5,
      corrected_next_den: 11,
      assistant_correction_next_tasks: 5,
      assistant_correction_den: 11,
      assistant_correction_rate: 45.5,
      correction_rate: 45.5,
      interrupted_tasks: 1,
      steered_tasks: 0,
      ended_on_failed_tool_tasks: 0,
      frustrated_next_tasks: 3,
    },
    {
      day: "2026-12-07",
      tasks: 410,
      corrected_next_tasks: 0,
      corrected_next_den: 0,
      assistant_correction_next_tasks: 0,
      assistant_correction_den: 0,
      assistant_correction_rate: null,
      correction_rate: null,
      interrupted_tasks: 0,
      steered_tasks: 0,
      ended_on_failed_tool_tasks: 0,
      frustrated_next_tasks: 0,
    },
  ],
  friction_targets: [
    {
      friction_target: "assistant",
      tasks: 29,
      share_rate: 8.5,
      corrected_n: 23,
      frustrated_n: 13,
    },
    {
      friction_target: "environment_or_tooling",
      tasks: 29,
      share_rate: 8.5,
      corrected_n: 21,
      frustrated_n: 2,
    },
    {
      friction_target: "none",
      tasks: 283,
      share_rate: 82.7,
      corrected_n: 30,
      frustrated_n: 5,
    },
  ],
  correction_kinds: [
    {
      correction_kind: "incomplete",
      tasks: 23,
      share_rate: 31.1,
      avg_rework_severity: 0.22,
    },
    {
      correction_kind: "wrong_approach",
      tasks: 21,
      share_rate: 28.4,
      avg_rework_severity: 1.05,
    },
  ],
  regimes: [
    {
      behavioral_regime: "high_context_or_cliff",
      outcome_state: "clean_accepted",
      tasks: 800,
      share_rate: 39.5,
      corrected_n: 0,
      corrected_den: 76,
      corrected_rate: 0,
    },
    {
      behavioral_regime: "verification_thrash",
      outcome_state: "accepted",
      tasks: 121,
      share_rate: 6.0,
      corrected_n: 0,
      corrected_den: 6,
      corrected_rate: 0,
    },
  ],
  handoff_and_specificity: [
    {
      dimension: "handoff_intent",
      value: "clarify_spec",
      tasks: 90,
      share_rate: 28.5,
      corrected_n: 19,
      corrected_den: 90,
      corrected_rate: 21.1,
    },
    {
      dimension: "handoff_intent",
      value: "redirect_fix",
      tasks: 38,
      share_rate: 12.0,
      corrected_n: 25,
      corrected_den: 38,
      corrected_rate: 65.8,
    },
    {
      dimension: "task_type",
      value: "feature",
      tasks: 75,
      share_rate: 8.1,
      corrected_n: 19,
      corrected_den: 55,
      corrected_rate: 34.5,
    },
    {
      dimension: "prompt_specificity",
      value: "2",
      tasks: 513,
      share_rate: 55.3,
      corrected_n: 9,
      corrected_den: 21,
      corrected_rate: 42.9,
    },
    {
      dimension: "rework_severity",
      value: "1",
      tasks: 44,
      share_rate: 59.5,
      corrected_n: 44,
      corrected_den: 44,
      corrected_rate: 100,
    },
  ],
  tasks: [
    {
      harness: "antigravity-cli",
      session_id: "a67d0df4-4543-4750-9dbd-f5aca1c88f5e",
      task_id: "73242634275bf7ab",
      project_bucket: "agent-introspection",
      model: "gemini-4-neon-high",
      effort: "high",
      started: "2026-12-09 23:31:09",
      duration_seconds: 18.5,
      outcome_state: "corrected",
      behavioral_regime: "clean_execution",
      friction_target_next: "assistant",
      correction_kind_next: "wrong_scope",
      rework_severity_next: 1,
      proactive_gap_next: 0.72,
      handoff_intent_next: "redirect_fix",
      task_type: "feature",
      dominant_error_category: "",
      failed_tool_calls: 0,
      total_rows: 123,
    },
  ],
};

function renderTab(tab: FrictionTab, ctx: ViewContextValue = CTX): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      <Friction data={SAMPLE_DATA} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Friction UX & dataviz helpers", () => {
  test("pickHarnessCorrectionPockets enforces >= 20 prompt floor and excludes thin harnesses", () => {
    const res = pickHarnessCorrectionPockets(SAMPLE_DATA["kpi"]!, 20);
    expect(res.best?.harness).toBe("oh-my-pi");
    expect(res.worst?.harness).toBe("antigravity-cli");
    expect(res.qualifying).toBe(3);
    expect(res.lowSampleFallback).toBe(false);
  });

  test("buildTargetSlices computes 100% composition for all vs friction-only scopes", () => {
    const all = buildTargetSlices(SAMPLE_DATA["friction_targets"]!, "all");
    expect(all.totalTasks).toBe(341);
    expect(all.slices[all.slices.length - 1]?.key).toBe("none");

    const active = buildTargetSlices(
      SAMPLE_DATA["friction_targets"]!,
      "friction_only",
    );
    expect(active.totalTasks).toBe(58);
    expect(active.slices).toHaveLength(2);
    expect(active.slices[0]?.sharePct).toBe(50);
  });

  test("pickPeakSignalDay, niceRateCeiling, humanHarnessName, outcomeDesc, and rankSearchMatch work deterministically", () => {
    expect(pickPeakSignalDay(SAMPLE_DATA["daily"]!, true)?.day).toBe(
      "2026-11-28",
    );
    expect(niceRateCeiling([45.5, 7.5], 20)).toBe(50);
    expect(humanHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(outcomeDesc("clean_accepted")).toContain("no correction");
    expect(rankSearchMatch("agent", "agent-introspection", "")).toBeGreaterThan(
      rankSearchMatch("agent", "raidar", "agent"),
    );
  });
});

describe("Friction view tabs (Lab Notebook exemplar)", () => {
  test("Tab 1 (Trends & signals) renders 4-up highlights, harness pockets, and synced daily tracks", () => {
    const html = renderTab("trends");
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("Oh-My-Pi");
    expect(html).toContain("Antigravity CLI");
    expect(html).toContain("15.7%");
    expect(html).not.toContain("&lt;20% low");
    expect(html).toContain("All corrections");
    expect(html).toContain("Daily correction rates");
    expect(html).toContain("chart-scope-badge");
    expect(html).toContain("82 of 765 labelled tasks");
    expect(html).toContain(
      "Daily denominator volume (labelled follow-up prompts)",
    );
    expect(html).toContain("chart-volume-strip");
    expect(html).toContain("Daily labelled volume");
    expect(html).toContain("Assistant corrections (0–30%)");
    expect(html).toContain("All-cause corrections (0–30%)");
    expect(html).toContain("Daily friction signals");
    expect(html).toContain("Daily interrupts &amp; steers");
    expect(html).toContain("0.9% · 14/1.5K");
    expect(html).toContain("tracked tasks)");
    expect(html).toContain("Drop −38.3 pp");
    expect(html).toContain("14d vs 42d");
    expect(html).toContain("17.1% vs 7.5%");
    expect(html).toContain("14.5% vs 52.8%");
    expect(html).toContain("Mid-turn");
    expect(html).toContain("Sentiment");
    expect(html).toContain("toolbar-scope-note");
    expect(html).toContain("Explicit assistant");
    expect(html).toContain("Lower is better ↓");
    expect(html).toContain("Prior 42d avg");
    expect(html).not.toContain(" obs.)");
    expect(html).not.toContain("Steady");
    expect(html).not.toContain("View as table");
  });

  test("keeps 14d trend comparison separate from selected-range hero when windows diverge", () => {
    const diverged: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      kpi: [
        {
          ...SAMPLE_DATA["kpi"]![0],
          assistant_correction_rate: 10.0,
          proactive_gap_rate: 12.0,
        },
      ],
      trend: [
        {
          ...SAMPLE_DATA["trend"]![0],
          trend_state: "worsening_emerging",
          recent_rate: 30.0,
          prior_rate: 15.0,
          recent_proactive_gap_rate: 25.0,
          prior_proactive_gap_rate: 15.0,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...CTX, filters: { ...FILTERS, range: 180 } }}
      >
        <Friction data={diverged} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(html).toContain('<div class="highlight-hero">10.0%</div>');
    expect(html).toContain("30.0% vs 15.0%");
    expect(html).toContain('<div class="highlight-hero">12.0%</div>');
    expect(html).toContain("25.0% vs 15.0%");
    expect(html).toContain("Up +10.0 pp");
    expect(html).not.toContain("15.0% (−5.0 pp)");
  });

  test("Tab 1 shows inline Not applicable steer notice when filtered to Antigravity CLI", () => {
    const html = renderTab("trends", {
      ...CTX,
      filters: { ...FILTERS, harness: "antigravity-cli" },
    });
    expect(html).toContain("Mid-task steers: Not applicable");
    expect(html).toContain("Antigravity CLI does not emit mid-task steers.");
  });

  test("Tab 1 treats alignment=not emitted on friction.steer as Not applicable with disclosure", () => {
    const notEmittedRegistry: Registry = {
      ...REGISTRY,
      support: REGISTRY.support.map((entry) =>
        entry.signal === "friction.steer" && entry.harness === "antigravity-cli"
          ? { ...entry, alignment: "not emitted" as const }
          : entry,
      ),
    };
    const html = renderTab("trends", {
      ...CTX,
      registry: notEmittedRegistry,
      filters: { ...FILTERS, harness: "antigravity-cli" },
    });
    expect(html).toContain("Mid-task steers: Not applicable");
    expect(html).toContain("Antigravity CLI does not emit mid-task steers.");
    expect(html).toContain("Daily interrupts</span>");
    expect(html).not.toContain("Daily interrupts &amp; steers");
    expect(html).toContain('class="highlight-hero-unit">interrupts</span>');
  });

  test("Tab 2 and Tab 3 render 90d snapshot horizon disclosure when coverage is partial", () => {
    const partialCtx: ViewContextValue = {
      ...CTX,
      coverage: {
        source: "task_diagnostics_snapshot",
        horizonDays: 90,
        horizonStart: "2026-09-11T00:00:00.000Z",
        coveredStart: "2026-09-11T00:00:00.000Z",
        state: "partial",
        reason: "snapshot_horizon",
        scope: "datasets",
        datasets: [
          "friction_targets",
          "correction_kinds",
          "regimes",
          "handoff_and_specificity",
          "tasks",
        ],
      },
    };
    const attrHtml = renderTab("attribution", partialCtx);
    expect(attrHtml).toContain("snapshot-horizon-note");
    expect(attrHtml).toContain("90-day live snapshot");
    const handoffHtml = renderTab("handoffs", partialCtx);
    expect(handoffHtml).toContain("snapshot-horizon-note");
    expect(handoffHtml).toContain("90-day live snapshot");
  });

  test("Tab 2 (Attribution & regimes) renders target donut, correction kinds, and regime-outcome bars", () => {
    const html = renderTab("attribution");
    expect(html).toContain("Friction targets");
    expect(html).toContain("All follow-ups");
    expect(html).toContain("Friction only");
    expect(html).toContain("Correction kinds &amp; rework severity");
    expect(html).toContain("1.05 / 2");
    expect(html).toContain("Behavioral regimes");
    expect(html).toContain("High context or cache cliff");
    expect(html).toContain("Clean accepted");
    expect(html).not.toContain(">high_context_or_cliff<");
    expect(html).not.toContain(">environment_or_tooling<");
    expect(html).not.toContain(">wrong_approach<");
  });

  test("Tab 3 (Handoffs & tasks) renders dimension switcher donut and sortable recent tasks with session links", () => {
    const html = renderTab("handoffs");
    expect(html).toContain("Follow-up handoffs &amp; prompt profile");
    expect(html).toContain("Handoff intents");
    expect(html).toContain("Prompt specificity");
    expect(html).toContain("Rework severity");
    expect(html).not.toContain(">Task types<");
    expect(html).toContain("Clarify specification");
    expect(html).toContain("Recent friction tasks");
    expect(html).toContain("a67d…8f5e");
    expect(html).toContain("agent-introspection");
    expect(html).toContain("Wrong scope");
    expect(html).not.toContain(">clarify_spec<");
    expect(html).not.toContain(">wrong_scope<");

    const apiShapedTasksData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      tasks: [
        {
          harness: "claude-code",
          session_id: "sess-friction-turn-4",
          task_id: "task-4",
          turn_index: 4,
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          model: "claude-opus-4-6",
          effort: "high",
          started: "2026-12-06 10:15:00",
          duration_seconds: 95,
          outcome_state: "corrected",
          behavioral_regime: "env_tool_friction",
          friction_target_next: "assistant",
          correction_kind_next: "wrong_scope",
          rework_severity_next: 1,
          proactive_gap_next: 0,
          handoff_intent_next: "redirect_fix",
          task_type: "bugfix",
          dominant_error_category: "test_or_lint",
          failed_tool_calls: 2,
          total_rows: 1,
        },
      ],
    };
    const apiHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Friction data={apiShapedTasksData} initialTab="handoffs" />
      </ViewContext.Provider>,
    );
    expect(apiHtml).toContain("turn=4");
    expect(apiHtml).toContain("from=friction");
  });

  test("Tab 1 shows window-matched unfiltered totals in ChartScopeBadge when scope_totals are present", () => {
    const scopedData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      trend: [
        {
          ...SAMPLE_DATA["trend"]![0],
          unfiltered_tasks: 2400,
          unfiltered_labelled_tasks: 620,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Friction data={scopedData} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("82 of 620 labelled tasks");
    expect(html).toContain("765 of 2,400 root tasks");
  });

  test("#198: Behavioral regimes footer suppresses UTC boundary mismatch note when totals match identically", () => {
    const matchingData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      kpi: [{ ...SAMPLE_DATA["kpi"]![0], tasks: 921 }],
    };
    const matchHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Friction data={matchingData} initialTab="attribution" />
      </ViewContext.Provider>,
    );
    expect(matchHtml).toContain(
      "921 task records across 2 regime-outcome pairs.",
    );
    expect(matchHtml).not.toContain(
      "daily-total tasks due to UTC boundary timing",
    );

    const mismatchHtml = renderTab("attribution");
    expect(mismatchHtml).toContain(
      "(vs. 1,951 daily-total tasks due to UTC boundary timing)",
    );
  });

  test("#199: codex_exec headless harness renders Not applicable on highlights and Attribution instead of silent dashes or 0 interrupts", () => {
    const headlessData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      trend: [
        {
          trend_state: "insufficient_history",
          recent_rate: null,
          prior_rate: null,
          recent_proactive_gap_rate: null,
          prior_proactive_gap_rate: 0,
          active_days: 10,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 436,
          interrupted_tasks: 0,
          interrupt_observed_tasks: 0,
          interrupted_rate: null,
          steered_tasks: 0,
          steer_observed_tasks: 0,
          steered_rate: null,
          ended_on_failed_tool_tasks: 5,
          ended_on_failed_tool_rate: 1.1,
          corrected_next_tasks: 0,
          corrected_next_den: 0,
          correction_rate: null,
          assistant_correction_next_tasks: 0,
          assistant_correction_den: 0,
          assistant_correction_rate: null,
          proactive_gap_next_tasks: 0,
          proactive_gap_next_den: 0,
          proactive_gap_rate: null,
          frustrated_next_tasks: 0,
          frustrated_rate: null,
        },
      ],
      friction_targets: [],
      correction_kinds: [],
    };
    const headlessRegistry: Registry = {
      ...REGISTRY,
      harnesses: [
        ...REGISTRY.harnesses,
        { harness: "codex_exec", label: "Codex exec", enabled: 1 },
      ],
      support: [
        ...REGISTRY.support,
        ...[
          "intent.corrected",
          "intent.friction_target",
          "intent.frustration",
          "intent.correction_kind",
          "friction.interrupt",
          "friction.steer",
          "friction.handoff_intent",
        ].map((signal) => ({
          signal,
          harness: "codex_exec" as const,
          harness_label: "Codex exec",
          alignment: "not applicable" as const,
          route: "",
          note: signal.startsWith("friction.")
            ? "Headless: no user can interrupt."
            : "Headless one-shot runs have no next prompt.",
        })),
      ],
    };
    const headlessCtx: ViewContextValue = {
      ...CTX,
      registry: headlessRegistry,
      filters: { ...FILTERS, harness: "codex_exec" },
    };
    const trendsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={headlessCtx}>
        <Friction data={headlessData} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(trendsHtml).toContain("Not applicable");
    expect(trendsHtml).not.toContain("0 interrupts");
    expect(trendsHtml).not.toContain("Low history");
    expect(trendsHtml).not.toContain("No labelled prompts");
    expect(trendsHtml).not.toContain("— vs 0.0%");

    const attrHtml = renderToStaticMarkup(
      <ViewContext.Provider value={headlessCtx}>
        <Friction data={headlessData} initialTab="attribution" />
      </ViewContext.Provider>,
    );
    expect(attrHtml).toContain("Not applicable");
    expect(attrHtml).not.toContain(
      "No friction target labels in the selected range.",
    );
  });

  test("#200 #205: active-days mode uses active-day baseline labels and Outcome cell includes full title tooltip", () => {
    const activeCtx: ViewContextValue = {
      ...CTX,
      filters: { ...FILTERS, window_mode: "active" },
    };
    const activeHtml = renderTab("trends", activeCtx);
    expect(activeHtml).toContain("14 vs 42 active days");
    expect(activeHtml).toContain("Prior 42 active-day avg");
    expect(activeHtml).toContain("Recent 14 active days proactive-gap rate");
    expect(activeHtml).not.toContain("Prior 42d avg");
    expect(activeHtml).not.toContain("Trailing 14d proactive-gap rate");

    const frustratedTaskData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      tasks: [
        {
          ...SAMPLE_DATA["tasks"]![0],
          outcome_state: "corrected_frustrated",
        },
      ],
    };
    const handoffsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Friction data={frustratedTaskData} initialTab="handoffs" />
      </ViewContext.Provider>,
    );
    expect(handoffsHtml).toContain('title="Corrected (frustrated)"');
    expect(handoffsHtml).toContain("Corrected (frustrated)");
  });
});
