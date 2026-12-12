import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import Instruction, { type InstructionTab } from ".";
import {
  aggregateLoadMix,
  humanHarnessName,
  medianOf,
  niceRateCeiling,
  pickHeaviestLoadBucket,
  pickIgnoredPockets,
  rankSearchMatch,
} from "./model";
import { filterAndSortTargets, sortMixSlices, toTargetItems } from "./targets";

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
      signal: "instruction.ignored",
      scope: "harness",
      view: "instruction",
      view_title: "Instruction",
      title: "Ignored instruction corrections",
      question: "How often did agents ignore an explicit instruction?",
      unit: "percent",
      formula: "ignored / labelled",
    },
    {
      signal: "instruction.loads",
      scope: "harness",
      view: "instruction",
      view_title: "Instruction",
      title: "Instruction loads",
      question: "Which docs and skills loaded?",
      unit: "count",
      formula: "count(instruction_loads)",
    },
  ],
  routes: [],
  support: [
    {
      signal: "instruction.ignored",
      harness: "claude-code",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
    {
      signal: "instruction.loads",
      harness: "claude-code",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
  ],
  exclusions: [],
  hidden: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "oh-my-pi", label: "Oh-My-Pi", enabled: 1 },
  ],
  enabled_harnesses: ["claude-code", "oh-my-pi"],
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
      trend_state: "improving_resolved",
      window_mode: "calendar",
      recent_rate: 2.6,
      prior_rate: 24.8,
      rate_ratio: 0.1,
      recent_den: 307,
      active_days: 46,
      recent_missed_context_rate: 0.0,
      prior_missed_context_rate: 0.3,
    },
  ],
  kpi: [
    {
      harness: "",
      tasks: 1951,
      instruction_load_calls: 2245,
      ignored_instruction_tasks: 8,
      ignored_instruction_rate: 2.6,
      missed_context_tasks: 0,
      missed_context_rate: 0,
      corrected_next_den: 307,
      total_compactions: 86,
      explicit_compactions: 16,
      inferred_compactions: 70,
    },
  ],
  daily: [
    {
      day: "2026-11-28",
      tasks: 181,
      instruction_load_calls: 194,
      ignored_instruction_tasks: 4,
      missed_context_tasks: 0,
      corrected_next_den: 71,
      ignored_instruction_rate: 5.6,
      missed_context_rate: 0,
      total_compactions: 8,
      explicit_compactions: 7,
      inferred_compactions: 1,
    },
    {
      day: "2026-11-29",
      tasks: 64,
      instruction_load_calls: 149,
      ignored_instruction_tasks: 1,
      missed_context_tasks: 0,
      corrected_next_den: 10,
      ignored_instruction_rate: 10,
      missed_context_rate: 0,
      total_compactions: 4,
      explicit_compactions: 4,
      inferred_compactions: 0,
    },
    {
      day: "2026-12-06",
      tasks: 158,
      instruction_load_calls: 114,
      ignored_instruction_tasks: 0,
      missed_context_tasks: 0,
      corrected_next_den: 0,
      ignored_instruction_rate: null,
      missed_context_rate: null,
      total_compactions: 4,
      explicit_compactions: 0,
      inferred_compactions: 4,
    },
  ],
  loads_by_kind: [
    {
      harness: "codex_exec",
      load_kind: "agents_doc",
      loads: 498,
      sessions: 151,
      unique_targets: 36,
      context_chars: 847797,
    },
    {
      harness: "claude-code",
      load_kind: "plugin",
      loads: 439,
      sessions: 68,
      unique_targets: 8,
      context_chars: 0,
    },
    {
      harness: "oh-my-pi",
      load_kind: "reference_doc",
      loads: 187,
      sessions: 24,
      unique_targets: 118,
      context_chars: 0,
    },
  ],
  top_targets: [
    {
      load_kind: "agents_doc",
      target_name: "AGENTS.md",
      loads: 366,
      sessions: 157,
      harnesses: "claude-code, codex_exec",
      context_chars: 452977,
      avg_context_chars: 1234.3,
      last_seen: "2026-12-09 15:37:17",
      total_rows: 660,
    },
    {
      load_kind: "plugin",
      target_name: "third-party",
      loads: 134,
      sessions: 68,
      harnesses: "claude-code",
      context_chars: 0,
      avg_context_chars: 0,
      last_seen: "2026-12-09 15:37:09",
      total_rows: 660,
    },
  ],
  by_bucket: [
    {
      project_bucket: "enaible-analyzers",
      bucket_class: "code_repo",
      tasks: 176,
      instruction_load_calls: 137,
      loads_per_task: 0.78,
      ignored_instruction_tasks: 1,
      missed_context_tasks: 0,
      corrected_next_den: 16,
      ignored_instruction_rate: 6.25,
      missed_context_rate: 0,
      compaction_count: 5,
    },
    {
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      tasks: 924,
      instruction_load_calls: 420,
      loads_per_task: 0.45,
      ignored_instruction_tasks: 3,
      missed_context_tasks: 0,
      corrected_next_den: 69,
      ignored_instruction_rate: 4.35,
      missed_context_rate: 0,
      compaction_count: 28,
    },
    {
      project_bucket: "oh-my-pi-config",
      bucket_class: "config_tooling",
      tasks: 393,
      instruction_load_calls: 552,
      loads_per_task: 1.4,
      ignored_instruction_tasks: 2,
      missed_context_tasks: 0,
      corrected_next_den: 138,
      ignored_instruction_rate: 1.45,
      missed_context_rate: 0,
      compaction_count: 43,
    },
    {
      project_bucket: "skills",
      bucket_class: "config_tooling",
      tasks: 101,
      instruction_load_calls: 384,
      loads_per_task: 3.8,
      ignored_instruction_tasks: 1,
      missed_context_tasks: 0,
      corrected_next_den: 27,
      ignored_instruction_rate: 3.7,
      missed_context_rate: 0,
      compaction_count: 6,
    },
    {
      project_bucket: "scout",
      bucket_class: "code_repo",
      tasks: 12,
      instruction_load_calls: 38,
      loads_per_task: 3.17,
      ignored_instruction_tasks: 0,
      missed_context_tasks: 0,
      corrected_next_den: 0,
      ignored_instruction_rate: null,
      missed_context_rate: null,
      compaction_count: 0,
    },
  ],
};

function renderTab(tab: InstructionTab, ctx: ViewContextValue = CTX): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      <Instruction data={SAMPLE_DATA} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Instruction UX & dataviz helpers", () => {
  test("pickIgnoredPockets enforces >= 20 prompt floor and excludes thin cohorts", () => {
    const res = pickIgnoredPockets(SAMPLE_DATA["by_bucket"]!, 20);
    expect(res.best?.bucket).toBe("oh-my-pi-config");
    expect(res.worst?.bucket).toBe("agent-introspection");
    expect(res.lowSampleFallback).toBe(false);
    expect(res.qualifying).toBe(3);
  });

  test("pickHeaviestLoadBucket enforces >= 20 task floor", () => {
    const top = pickHeaviestLoadBucket(SAMPLE_DATA["by_bucket"]!, 20);
    expect(top?.bucket).toBe("skills");
    expect(top?.loadsPerTask).toBe(3.8);
  });

  test("humanHarnessName translates oh-my-pi / omp consistently", () => {
    expect(humanHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(humanHarnessName("omp")).toBe("Oh-My-Pi");
    expect(humanHarnessName("claude-code")).toBe("Claude Code");
  });

  test("aggregateLoadMix builds 100% composition by kind and by harness", () => {
    const byKind = aggregateLoadMix(SAMPLE_DATA["loads_by_kind"]!, "kind");
    expect(byKind.totalLoads).toBe(1124);
    expect(byKind.slices).toHaveLength(3);
    expect(byKind.slices[0]?.label).toBe("AGENTS.md read");
    const byHarness = aggregateLoadMix(
      SAMPLE_DATA["loads_by_kind"]!,
      "harness",
    );
    expect(byHarness.slices.map((s) => s.label)).toContain("Oh-My-Pi");
  });

  test("niceRateCeiling, medianOf, and rankSearchMatch behave deterministically", () => {
    expect(niceRateCeiling([10, 24.8], 10)).toBe(30);
    expect(niceRateCeiling([0, 0.3], 5)).toBe(5);
    expect(medianOf([1.4, 3.0, 4.3, 0])).toBe(2.2);
    expect(rankSearchMatch("agents", "AGENTS.md", "")).toBeGreaterThan(
      rankSearchMatch("agents", "SKILL.md", "AGENTS.md"),
    );
  });
});

describe("Instruction view tabs (Lab Notebook exemplar)", () => {
  test("Tab 1 (Compliance & activity) renders 4-up highlights, Stable vocabulary, and synced daily tracks", () => {
    const html = renderTab("compliance");
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("projects with ≥ 20 prompts");
    expect(html).toContain("projects with ≥ 20 root tasks");
    expect(html).not.toContain("instr-dl-note");
    expect(html).toContain("Load mix");
    expect(html).toContain("Split events");
    expect(html).toContain("Root-task pressure");
    expect(html).toContain("toolbar-scope-note");
    expect(html).toContain("Stable");
    expect(html).not.toContain("Steady");
    expect(html).toContain("Daily compliance rates");
    expect(html).toContain("chart-scope-badge");
    expect(html).toContain("81 of 403 labelled tasks");
    expect(html).toContain(
      "Daily denominator volume (labelled follow-up prompts)",
    );
    expect(html).toContain("chart-volume-strip");
    expect(html).toContain("Daily labelled volume");
    expect(html).toContain("Daily loads and compactions");
    expect(html).toContain("Daily root-task loads");
    expect(html).toContain("Daily root-task compactions (explicit + inferred)");
    expect(html).toContain("Lower is better ↓");
    expect(html).toContain("Prior 42d avg");
    expect(html).toContain("14d vs 42d");
    expect(html).toContain("2.6% vs 24.8%");
    expect(html).not.toContain("Zero-activity day");
    expect(html).not.toContain("View as table");
  });

  test("excludes low-sample (< 50 labelled prompts) spike days from Y-axis rate ceilings", () => {
    const spiky: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      daily: [
        ...SAMPLE_DATA["daily"]!,
        {
          day: "2026-12-02",
          tasks: 12,
          instruction_load_calls: 20,
          ignored_instruction_tasks: 7,
          missed_context_tasks: 4,
          corrected_next_den: 8,
          ignored_instruction_rate: 87.5,
          missed_context_rate: 50.0,
          total_compactions: 0,
          explicit_compactions: 0,
          inferred_compactions: 0,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Instruction data={spiky} initialTab="compliance" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Ignored instructions (0–30%)");
    expect(html).toContain("Missed context (0–5%)");
  });

  test("keeps 14d vs 42d trend distinct from selected-range hero on long ranges", () => {
    const diverged: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      kpi: [
        {
          ...SAMPLE_DATA["kpi"]![0],
          ignored_instruction_rate: 9.0,
          missed_context_rate: 1.0,
        },
      ],
      trend: [
        {
          ...SAMPLE_DATA["trend"]![0],
          trend_state: "worsening_emerging",
          recent_rate: 28.0,
          prior_rate: 14.0,
          recent_missed_context_rate: 6.0,
          prior_missed_context_rate: 2.0,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...CTX, filters: { ...FILTERS, range: 180 } }}
      >
        <Instruction data={diverged} initialTab="compliance" />
      </ViewContext.Provider>,
    );
    expect(html).toContain('<div class="highlight-hero">9.0%</div>');
    expect(html).toContain("28.0% vs 14.0%");
    expect(html).toContain('<div class="highlight-hero">1.0%</div>');
    expect(html).toContain("6.0% vs 2.0%");
    expect(html).not.toContain("14.0% (−5.0 pp)");
  });

  test("Tab 2 (Load mix & targets) renders linked donut + ranked bars with blank unemitted chars", () => {
    const html = renderTab("targets");
    expect(html).toContain("Instruction load mix");
    expect(html).toContain("Top loaded targets");
    expect(html).toContain("Scope: All sessions (incl. subagents)");
    expect(html).toContain("By load kind");
    expect(html).toContain("By harness");
    expect(html).toContain("All kinds (2)");
    expect(html).toContain("Blank context size = not emitted by harness.");
    expect(html).toContain("AGENTS.md read");
    expect(html).toContain("Plugin load");
    expect(html).not.toContain(">agents_doc<");
    expect(html).not.toContain(">reference_doc<");
  });

  test("Tab 3 (Projects) renders calibrated side-by-side comparison bars with medians and honest blanks", () => {
    const html = renderTab("projects");
    expect(html).toContain("Project instruction compliance");
    expect(html).toContain("Scope: Root-task rollups");
    expect(html).toContain("Active in window");
    expect(html).toContain("Labelled only");
    expect(html).toContain("Column median");
    expect(html).toContain("Low sample (&lt; 20 prompts)");
    expect(html).toContain(
      "1 of 5 active projects in this window have zero labelled follow-up prompts and render blank on compliance columns.",
    );
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain(">config_tooling<");
  });

  test("Tab 1 shows window-matched unfiltered totals in ChartScopeBadge when scope_totals are present", () => {
    const scopedData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      trend: [
        {
          ...SAMPLE_DATA["trend"]![0],
          unfiltered_tasks: 1200,
          unfiltered_labelled_tasks: 500,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Instruction data={scopedData} initialTab="compliance" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("81 of 500 labelled tasks");
    expect(html).toContain("403 of 1,200 root tasks");
  });

  test("#152 surfaces context.compaction caveats in CoverageCaveatStrip", () => {
    const compactionCtx: ViewContextValue = {
      ...CTX,
      registry: {
        ...REGISTRY,
        signals: [
          ...REGISTRY.signals,
          {
            signal: "context.compaction",
            scope: "harness",
            view: "context",
            view_title: "Context",
            title: "Context compaction",
            question: "When was context compacted?",
            unit: "count",
            formula: "count(compactions)",
          },
        ],
        support: [
          ...REGISTRY.support,
          {
            signal: "context.compaction",
            harness: "claude-code",
            alignment: "aligned",
            route: "hook",
            note: "",
          },
          {
            signal: "context.compaction",
            harness: "oh-my-pi",
            alignment: "not emitted",
            route: "inferred",
            note: "Inferred from prompt drops.",
          },
        ],
      } as unknown as Registry,
    };
    const html = renderTab("compliance", compactionCtx);
    expect(html).toContain(
      "Context compaction: 1/2 harnesses (Oh-My-Pi not emitted)",
    );
  });

  test("#201 hides Context size (0-1 chars) legend when zero targets emit character lengths", () => {
    const noCharsData: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      top_targets: [
        {
          load_kind: "skill",
          target_name: "testing-approach",
          loads: 61,
          sessions: 12,
          harnesses: "antigravity-cli",
          context_chars: 0,
          avg_context_chars: 0,
          last_seen: "2026-12-09 15:00:00",
          total_rows: 1,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Instruction data={noCharsData} initialTab="targets" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Loads (0–61)");
    expect(html).not.toContain("Context size (0–1 chars)");
  });

  test("#202 keeps blank/unemitted Context size rows at the bottom in both asc and desc sorts", () => {
    const { slices } = aggregateLoadMix(SAMPLE_DATA["loads_by_kind"]!, "kind");
    const mixAsc = sortMixSlices(slices, { key: "contextChars", dir: "asc" });
    const mixDesc = sortMixSlices(slices, { key: "contextChars", dir: "desc" });
    expect(mixAsc[0]?.key).toBe("agents_doc");
    expect(mixDesc[0]?.key).toBe("agents_doc");

    const items = toTargetItems([
      {
        load_kind: "plugin",
        target_name: "blank-a",
        loads: 100,
        sessions: 20,
        harnesses: "claude-code",
        context_chars: 0,
      },
      {
        load_kind: "agents_doc",
        target_name: "small-doc",
        loads: 50,
        sessions: 10,
        harnesses: "claude-code",
        context_chars: 500,
      },
      {
        load_kind: "agents_doc",
        target_name: "big-doc",
        loads: 30,
        sessions: 8,
        harnesses: "claude-code",
        context_chars: 5000,
      },
    ]);
    const targetsAsc = filterAndSortTargets(items, "", "", {
      key: "chars",
      dir: "asc",
    });
    const targetsDesc = filterAndSortTargets(items, "", "", {
      key: "chars",
      dir: "desc",
    });
    expect(targetsAsc.map((i) => i.targetName)).toEqual([
      "small-doc",
      "big-doc",
      "blank-a",
    ]);
    expect(targetsDesc.map((i) => i.targetName)).toEqual([
      "big-doc",
      "small-doc",
      "blank-a",
    ]);
  });

  test("#203 uses active-day baseline labels when window_mode=active", () => {
    const activeCtx: ViewContextValue = {
      ...CTX,
      filters: { ...FILTERS, window_mode: "active" },
    };
    const html = renderTab("compliance", activeCtx);
    expect(html).toContain("Prior 42 active-day avg");
    expect(html).toContain("14 vs 42 active days");
    expect(html).not.toContain("Prior 42d avg");
    expect(html).not.toContain(">14d vs 42d<");
  });

  test("#204 reports qualifying project count (>= 20 labelled prompts) in Projects About the data popover", () => {
    const html = renderTab("projects");
    expect(html).toContain(
      "across 3 qualifying projects (≥ 20 labelled prompts; 4 labelled total)",
    );
  });
});
