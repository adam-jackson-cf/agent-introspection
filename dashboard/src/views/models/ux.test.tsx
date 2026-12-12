import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import { Models, type ModelsTab } from ".";
import { filterAndSortCohorts, sortMixSlices, toCohortItems } from "./cohorts";
import { sortDriftItems, toDriftItems } from "./drift";
import { sortProbes, toProbeItems } from "./orchestration";
import {
  sortLatencyItems,
  sortRetries,
  toLatencyItems,
  toRetryRows,
  type IncidentTab,
} from "./provider";
import {
  aggregateWorkloadMix,
  COMPACT_STATE_LABELS,
  fmtAttemptKind,
  fmtErrorClass,
  fmtFinePct,
  fmtPriorWithDelta,
  fmtRetryModel,
  isReasoningNotEmitted,
  layoutScatterLabels,
  niceLinearCeiling,
  niceRateCeiling,
  pickHarnessPockets,
  TREND_STATE_DESCRIPTIONS,
  workloadCompanionColumnLabel,
} from "./metrics";

const scatterLabelBox = (l: ReturnType<typeof layoutScatterLabels>[number]) => {
  const w = Math.max(48, l.label.length * 7.2 + 10);
  const x1 =
    l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - w : l.x - w / 2;
  return { x1, y1: l.y - 12, x2: x1 + w, y2: l.y + 3 };
};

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
      signal: "models.errored",
      scope: "harness",
      view: "models",
      view_title: "Models",
      title: "Errored root tasks",
      question: "How often do root tasks end in a model or provider error?",
      unit: "percent",
      formula: "errored_tasks / tasks",
    },
    {
      signal: "models.delegation",
      scope: "harness",
      view: "models",
      view_title: "Models",
      title: "Subagent delegation",
      question: "Which projects delegate heavily?",
      unit: "count",
      formula: "count(delegation_events)",
    },
  ],
  routes: [],
  support: [
    {
      signal: "models.errored",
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
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
    { harness: "codex_exec", label: "Codex exec", enabled: 1 },
  ],
  enabled_harnesses: [
    "claude-code",
    "oh-my-pi",
    "antigravity-cli",
    "codex_exec",
  ],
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
      delegated_error_rate_trend_state: "improving_resolved",
      window_mode: "calendar",
      recent_rate: 0.05,
      prior_rate: 0.7,
      recent_tasks: 2020,
      recent_delegated_error_rate: 0.0,
      prior_delegated_error_rate: 1.1,
      active_days: 42,
    },
  ],
  kpi: [
    {
      harness: "",
      tasks: 2020,
      errored_tasks: 1,
      errored_rate: 0.05,
      structural_clean_tasks: 1403,
      structural_tasks: 2020,
      structural_clean_rate: 69.5,
      delegated_tasks: 208,
      delegated_errored_tasks: 0,
      delegated_error_rate: 0.0,
      delegated_task_share_rate: 10.3,
      subagent_token_share: 25.1,
      subagent_tokens: 1_668_500_000,
      total_tokens: 6_600_000_000,
      reasoning_tokens: 3_200_000,
      model_steps: 38_800,
      avg_duration_seconds: 258,
      delegations: 1385,
    },
    {
      harness: "antigravity-cli",
      tasks: 887,
      errored_tasks: 0,
      errored_rate: 0.0,
      structural_clean_tasks: 856,
      structural_tasks: 887,
      structural_clean_rate: 96.5,
      delegated_tasks: 81,
      delegations: 152,
      subagent_tokens: 0,
      subagent_token_share: 0,
    },
    {
      harness: "oh-my-pi",
      tasks: 245,
      errored_tasks: 1,
      errored_rate: 0.4,
      structural_clean_tasks: 135,
      structural_tasks: 245,
      structural_clean_rate: 55.2,
      delegated_tasks: 48,
      delegations: 549,
      subagent_tokens: 268_500_000,
      subagent_token_share: 37.4,
    },
    {
      harness: "codex_exec",
      tasks: 434,
      errored_tasks: 0,
      errored_rate: 0.0,
      structural_clean_tasks: 0,
      structural_tasks: 434,
      structural_clean_rate: 0.0,
      delegated_tasks: 0,
      delegations: 0,
      subagent_tokens: 0,
      subagent_token_share: 0,
    },
  ],
  daily: [
    {
      day: "2026-11-28",
      tasks: 165,
      delegated_tasks: 12,
      errored_tasks: 0,
      errored_rate: 0.0,
      delegated_errored_tasks: 0,
      delegated_error_rate: 0.0,
      structural_clean_tasks: 105,
      structural_tasks: 165,
      structural_clean_rate: 63.6,
      reasoning_tokens: 240_000,
    },
    {
      day: "2026-12-02",
      tasks: 120,
      delegated_tasks: 18,
      errored_tasks: 1,
      errored_rate: 0.83,
      delegated_errored_tasks: 0,
      delegated_error_rate: 0.0,
      structural_clean_tasks: 24,
      structural_tasks: 120,
      structural_clean_rate: 20.0,
      reasoning_tokens: 390_000,
    },
  ],
  by_model_effort: [
    {
      harness: "antigravity-cli",
      model: "gemini-4-neon-high",
      effort: "high",
      service_tier: "standard",
      tasks: 882,
      structural_clean_tasks: 851,
      structural_tasks: 882,
      structural_clean_rate: 96.5,
      errored_tasks: 0,
      errored_rate: 0.0,
      total_tokens: 2_200_000_000,
      tokens_per_task: 2_500_000,
      duration_per_task: 222,
      reasoning_tokens: 0,
      model_steps: 9312,
    },
    {
      harness: "codex_exec",
      model: "gpt-6.2-sol",
      effort: "medium",
      service_tier: "priority",
      tasks: 245,
      structural_clean_tasks: 0,
      structural_tasks: 245,
      structural_clean_rate: 0.0,
      errored_tasks: 0,
      errored_rate: 0.0,
      total_tokens: 640_000_000,
      tokens_per_task: 2_600_000,
      duration_per_task: 180,
      reasoning_tokens: 410_000,
      model_steps: 2100,
    },
  ],
  provider_latency: [
    {
      model: "claude-opus-5-5",
      calls: 13625,
      rated_calls: 13621,
      failed: 0,
      error_rate: 0.0,
      disconnects: 0,
      mismatched_response_model: 0,
      ttft_p50: 1.2,
      ttft_p95: 3.5,
      p50: 5.0,
      p95: 26,
      output_rate: 98,
      output_rate_p50: 90,
      output_rate_p10: 53,
      tps_p50: 123,
      enough_calls: 1,
      enough_rate_calls: 1,
      enough_gen_calls: 1,
    },
    {
      model: "gpt-6.2-sol",
      calls: 7707,
      rated_calls: 7707,
      failed: 2,
      error_rate: 0.03,
      disconnects: 1,
      mismatched_response_model: 0,
      ttft_p50: 1.7,
      ttft_p95: 8.1,
      p50: 9.2,
      p95: 38,
      output_rate: 58,
      output_rate_p50: 55,
      output_rate_p10: 29,
      tps_p50: 71,
      enough_calls: 1,
      enough_rate_calls: 1,
      enough_gen_calls: 1,
    },
    {
      model: "gemini-4-neon",
      calls: 2,
      rated_calls: 1,
      failed: 1,
      error_rate: 100.0,
      disconnects: 0,
      mismatched_response_model: 0,
      ttft_p50: null,
      ttft_p95: null,
      p50: null,
      p95: null,
      output_rate: null,
      enough_calls: 0,
      enough_rate_calls: 0,
      enough_gen_calls: 0,
    },
  ],
  provider_retries: [
    {
      harness: "oh-my-pi",
      model: "",
      kind: "auto_retry",
      events: 79,
      p50_seconds: null,
      p95_seconds: null,
      last_seen: "2026-12-02T21:44:00Z",
    },
    {
      harness: "claude-code",
      model: "claude-opus-5-5",
      kind: "api_error",
      events: 3,
      p50_seconds: 1.2,
      p95_seconds: 4.1,
      last_seen: "2026-12-09T09:55:00Z",
    },
  ],
  provider_errors: [
    {
      harness: "codex_exec",
      model: "gpt-6.2-sol",
      error_class: "stream_disconnect",
      n: 1,
      last_seen: "2026-12-03T14:24:00Z",
    },
  ],
  delegation_summary: [
    {
      harness: "oh-my-pi",
      project_bucket: "oh-my-pi-config",
      bucket_class: "config_tooling",
      sessions: 225,
      delegation_calls: 549,
      child_sessions: 549,
      max_depth: 1,
    },
  ],
  probe_summary: [],
};

function renderModels(opts?: {
  data?: Record<string, Row[]>;
  initialTab?: ModelsTab;
  initialIncidentTab?: IncidentTab;
  initialExpandedModel?: string | null;
  ctx?: Partial<ViewContextValue>;
}) {
  return renderToStaticMarkup(
    <ViewContext.Provider value={{ ...CTX, ...opts?.ctx }}>
      <Models
        data={opts?.data ?? SAMPLE_DATA}
        initialTab={opts?.initialTab}
        initialIncidentTab={opts?.initialIncidentTab}
        initialExpandedModel={opts?.initialExpandedModel}
      />
    </ViewContext.Provider>,
  );
}

describe("Models helpers", () => {
  test("uses 'Stable' (never 'Steady') and maps every TrendState description", () => {
    expect(COMPACT_STATE_LABELS.persistent_flat).toBe("Stable");
    expect(Object.values(COMPACT_STATE_LABELS)).not.toContain("Steady");
    expect(TREND_STATE_DESCRIPTIONS.improving_resolved).toContain(
      "toward zero",
    );
    expect(TREND_STATE_DESCRIPTIONS.worsening_emerging).toContain("rise");
    expect(TREND_STATE_DESCRIPTIONS.persistent_flat).toContain(
      "no statistically",
    );
  });

  test("formats fine percentages, pp deltas, and humanized retry/error enums", () => {
    expect(fmtFinePct(0.05)).toBe("0.05%");
    expect(fmtFinePct(0.0)).toBe("0.0%");
    expect(fmtFinePct(69.5)).toBe("69.5%");
    expect(fmtPriorWithDelta(0.05, 0.7)).toBe("0.7% (-0.6 pp)");
    expect(fmtAttemptKind("api_error")).toBe("API error");
    expect(fmtAttemptKind("auto_retry_failed")).toBe("Auto retry failed");
    expect(fmtErrorClass("stream_disconnect")).toBe("Stream disconnect");
    expect(fmtRetryModel("")).toEqual({
      text: "Unattributed model",
      unattributed: true,
    });
  });

  test("pickHarnessPockets excludes headless codex_exec when requested", () => {
    const cleanPockets = pickHarnessPockets({
      kpiRows: SAMPLE_DATA["kpi"]!,
      rateKey: "structural_clean_rate",
      numKey: "structural_clean_tasks",
      denKey: "structural_tasks",
      minDen: 20,
      higherIsBetter: true,
      excludeHarnesses: ["codex_exec"],
    });
    expect(cleanPockets.best?.harness).toBe("antigravity-cli");
    expect(cleanPockets.worst?.harness).toBe("oh-my-pi");
  });

  test("aggregateWorkloadMix sums tasks and tokens cleanly", () => {
    const { slices, totalTasks } = aggregateWorkloadMix(
      SAMPLE_DATA["by_model_effort"]!,
      "model",
    );
    expect(totalTasks).toBe(1127);
    expect(slices[0]?.label).toBe("gemini-4-neon-high");
    expect(slices[1]?.label).toBe("gpt-6.2-sol");
  });

  test("aggregateWorkloadMix aggregates companion leader across collapsed Other slice and effort groups", () => {
    const cohorts: Row[] = [
      {
        model: "m-1",
        harness: "claude-code",
        effort: "high",
        tasks: 100,
        total_tokens: 1000,
        errored_tasks: 0,
      },
      {
        model: "m-2",
        harness: "claude-code",
        effort: "high",
        tasks: 90,
        total_tokens: 900,
        errored_tasks: 0,
      },
      {
        model: "m-3",
        harness: "codex-app",
        effort: "medium",
        tasks: 20,
        total_tokens: 200,
        errored_tasks: 0,
      },
      {
        model: "m-4",
        harness: "oh-my-pi",
        effort: "low",
        tasks: 15,
        total_tokens: 150,
        errored_tasks: 0,
      },
      {
        model: "m-5",
        harness: "oh-my-pi",
        effort: "low",
        tasks: 14,
        total_tokens: 140,
        errored_tasks: 0,
      },
    ];
    const byModel = aggregateWorkloadMix(cohorts, "model", 2);
    const other = byModel.slices.find((s) => s.key === "__other__");
    expect(other?.label).toBe("Other (3)");
    expect(other?.topCompanion).toBe("Oh-My-Pi");

    const byEffort = aggregateWorkloadMix(cohorts, "effort", 7);
    const high = byEffort.slices.find((s) => s.key === "high");
    expect(high?.topCompanion).toBe("m-1");
    expect(workloadCompanionColumnLabel("model")).toBe("Top harness");
    expect(workloadCompanionColumnLabel("effort")).toBe("Top model");
    expect(workloadCompanionColumnLabel("harness")).toBe("Top model");
  });

  test("layoutScatterLabels places dense 180d cluster labels with zero pairwise overlaps", () => {
    const pts = [
      { id: "a", label: "claude-haiku-5-5", x: 700, y: 72, r: 9.4 },
      { id: "b", label: "claude-fable-5-2", x: 674, y: 104, r: 6.9 },
      { id: "c", label: "claude-opus-5-5", x: 598, y: 107, r: 16 },
      { id: "d", label: "gpt-6.2-sol", x: 540, y: 140, r: 11 },
      { id: "e", label: "claude-fable-5-1", x: 542, y: 142, r: 8 },
      { id: "f", label: "gpt-6-sol", x: 545, y: 144, r: 7 },
      { id: "g", label: "claude-haiku-4-5-20251001", x: 548, y: 146, r: 6 },
    ];
    const bounds = { x1: 70, y1: 38, x2: 822, y2: 264 };
    const obstacles = [{ x1: 66, y1: 264, x2: 241, y2: 288 }];
    const placed = layoutScatterLabels(pts, bounds, obstacles);
    expect(placed.length).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < placed.length; i += 1) {
      const a = scatterLabelBox(placed[i]!);
      for (let j = i + 1; j < placed.length; j += 1) {
        const b = scatterLabelBox(placed[j]!);
        const overlaps =
          a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
        expect(overlaps).toBe(false);
      }
    }
  });

  test("aggregateWorkloadMix reports distinct model count and pins Other (N) at bottom", () => {
    const cohorts: Row[] = Array.from({ length: 10 }, (_, idx) => ({
      harness: "claude-code",
      model: `model-${idx + 1}`,
      effort: "high",
      tasks: idx < 7 ? 100 - idx * 10 : 15,
      total_tokens: 10_000,
      errored_tasks: 0,
    }));
    const mix = aggregateWorkloadMix(cohorts, "model", 7);
    expect(mix.slices.length).toBe(8);
    expect(mix.distinctCount).toBe(10);
    const sortedDesc = sortMixSlices(mix.slices, { key: "tasks", dir: "desc" });
    const sortedAsc = sortMixSlices(mix.slices, { key: "tasks", dir: "asc" });
    expect(sortedDesc[sortedDesc.length - 1]?.key).toBe("__other__");
    expect(sortedAsc[sortedAsc.length - 1]?.key).toBe("__other__");
  });

  test("sorts blank/null numeric columns last in ascending and descending order across cohorts, provider, and probes", () => {
    const cohorts = toCohortItems([
      {
        harness: "codex_exec",
        model: "m-unscored",
        tasks: 50,
        structural_clean_rate: 0,
        tokens_per_task: null,
        errored_rate: null,
      },
      {
        harness: "claude-code",
        model: "m-low",
        tasks: 50,
        structural_clean_rate: 25,
        tokens_per_task: 1000,
        errored_rate: 1,
      },
      {
        harness: "claude-code",
        model: "m-high",
        tasks: 50,
        structural_clean_rate: 95,
        tokens_per_task: 5000,
        errored_rate: 8,
      },
    ]);
    const cleanAsc = filterAndSortCohorts(cohorts, "", "", {
      key: "cleanRate",
      dir: "asc",
    });
    const cleanDesc = filterAndSortCohorts(cohorts, "", "", {
      key: "cleanRate",
      dir: "desc",
    });
    expect(cleanAsc.map((c) => c.model)).toEqual([
      "m-low",
      "m-high",
      "m-unscored",
    ]);
    expect(cleanDesc.map((c) => c.model)).toEqual([
      "m-high",
      "m-low",
      "m-unscored",
    ]);

    const latency = toLatencyItems(SAMPLE_DATA["provider_latency"]!);
    const ttftAsc = sortLatencyItems(latency, { key: "ttftP50", dir: "asc" });
    expect(ttftAsc[ttftAsc.length - 1]?.model).toBe("gemini-4-neon");
    const tpsAsc = sortLatencyItems(latency, { key: "outputRate", dir: "asc" });
    expect(tpsAsc[tpsAsc.length - 1]?.model).toBe("gemini-4-neon");

    const retries = toRetryRows(SAMPLE_DATA["provider_retries"]!);
    const waitAsc = sortRetries(retries, { key: "p50", dir: "asc" });
    expect(waitAsc[waitAsc.length - 1]?.p50).toBeNull();

    const probes = toProbeItems([
      {
        harness: "claude-code",
        model: "p-null",
        runs: 5,
        pass_rate: null,
        avg_score: null,
        proactive_pass_rate: null,
      },
      {
        harness: "claude-code",
        model: "p-val",
        runs: 5,
        pass_rate: 40,
        avg_score: 0.5,
        proactive_pass_rate: 20,
      },
    ]);
    expect(
      sortProbes(probes, { key: "passRate", dir: "asc" }).map((p) => p.model),
    ).toEqual(["p-val", "p-null"]);

    const drift = toDriftItems([
      {
        harness: "claude-code",
        model: "d-null",
        recent_tasks: 25,
        prior_tasks: 30,
        recent_error_rate: null,
        prior_error_rate: null,
        drift_alert: 0,
      },
      {
        harness: "claude-code",
        model: "d-alert",
        recent_tasks: 25,
        prior_tasks: 30,
        recent_error_rate: 8.0,
        prior_error_rate: 2.0,
        drift_alert: 1,
      },
    ]);
    expect(
      sortDriftItems(drift, { key: "errorShift", dir: "asc" }).map(
        (d) => d.model,
      ),
    ).toEqual(["d-alert", "d-null"]);
  });

  test("isReasoningNotEmitted checks registry support and falls back cleanly", () => {
    expect(isReasoningNotEmitted(REGISTRY, "antigravity-cli")).toBe(true);
    expect(isReasoningNotEmitted(REGISTRY, "codex_exec")).toBe(false);
    expect(isReasoningNotEmitted(REGISTRY, "")).toBe(false);
  });

  test("dynamic axis ceilings stay legible above peaks", () => {
    expect(niceRateCeiling([0.83])).toBe(5);
    expect(niceRateCeiling([12.4])).toBe(15);
    expect(niceLinearCeiling([121, 98], 60)).toBe(150);
  });
});

describe("Models view UX", () => {
  test("renders 4-up highlight strip, single-row toolbar, and synced daily panels", () => {
    const html = renderModels({ initialTab: "daily" });
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("Root task error");
    expect(html).toContain("0.05%");
    expect(html).toContain("Delegated error");
    expect(html).toContain("Structural clean");
    expect(html).toContain("434 unscored");
    expect(html).toContain("Model volume");
    expect(html).toContain("6.6B");
    expect(html).toContain("highlight-tag");
    expect(html).toContain("highlight-dot-ok");
    expect(html).toContain("highlight-dot-models");
    expect(html).toContain("toolbar-scope-note");
    expect(html).toContain("Ranked among harnesses with ≥ 20 tasks");
    expect(html).not.toContain("models-dl-note");
    expect(html).not.toContain("models-card-polarity");
    expect(html).toContain("Daily reliability rates");
    expect(html).toContain("Daily task volume &amp; reasoning");
    expect(html).toContain("Subagent token volume:");
    expect(html).toContain("reasoning token volume (UTC days)");
    expect(html).not.toContain("token spend");
    expect(html).not.toContain("Steady");
    expect(html).not.toContain("Data from");
    expect(html).not.toContain("View as table");
    expect(html).not.toContain("For agent");
  });

  test("uses truthful trend-state description for non-resolved states", () => {
    const html = renderModels({
      data: {
        ...SAMPLE_DATA,
        trend: [
          {
            trend_state: "worsening_emerging",
            delegated_error_rate_trend_state: "persistent_flat",
            window_mode: "calendar",
            recent_rate: 4.2,
            prior_rate: 1.0,
            recent_tasks: 120,
            recent_delegated_error_rate: 0.5,
            prior_delegated_error_rate: 0.5,
            active_days: 14,
          },
        ],
      },
    });
    expect(html).toContain("sustained rise above prior baseline");
    expect(html).toContain("no statistically significant shift");
    expect(html).not.toContain("verified drop toward zero");
  });

  test("cohorts tab renders linked donut, omission note, and blank unscored Codex exec clean rate", () => {
    const html = renderModels({ initialTab: "cohorts" });
    expect(html).toContain("Workload composition");
    expect(html).toContain("token volume grouped by model");
    expect(html).not.toContain("token spend");
    expect(html).toContain("Task-level cohorts");
    expect(html).toContain("gemini-4-neon-high");
    expect(html).toContain(
      "Blank structural clean = non-interactive Codex exec (unscored)",
    );
  });

  test("provider tab renders scatter map, uniform latency bars, and retries/failed-calls toggle", () => {
    const retriesHtml = renderModels({
      initialTab: "provider",
      initialIncidentTab: "retries",
      initialExpandedModel: "claude-opus-5-5",
    });
    expect(retriesHtml).toContain("Responsiveness vs. throughput map");
    expect(retriesHtml).toContain(
      "Call-level latency, throughput &amp; errors",
    );
    expect(retriesHtml).toContain("Provider retries &amp; failed calls");
    expect(retriesHtml).toContain("Unattributed model");
    expect(retriesHtml).toContain("API error");
    expect(retriesHtml).toContain("123 tok/s");
    expect(retriesHtml).not.toContain(">api_error<");

    const errorsHtml = renderModels({
      initialTab: "provider",
      initialIncidentTab: "errors",
    });
    expect(errorsHtml).toContain("Stream disconnect");
    expect(errorsHtml).not.toContain(">stream_disconnect<");
  });

  test("orchestration tab renders per-harness subagent cards, delegation table, and actionable canary empty state", () => {
    const html = renderModels({ initialTab: "orchestration" });
    expect(html).toContain("Delegation topology");
    expect(html).toContain("own total token volume");
    expect(html).not.toContain("token spend");
    expect(html).toContain("Not split");
    expect(html).toContain("oh-my-pi-config");
    expect(html).toContain("Canary probes");
    expect(html).toContain("Zero canary probe runs in the selected range");
    expect(html).toContain("Open Health overview →");
  });

  test("provider retries empty state omits stale clear-bucket-filter hint", () => {
    const html = renderModels({
      data: { provider_retries: [] },
      initialTab: "provider",
      initialIncidentTab: "retries",
    });
    expect(html).toContain("Zero recorded retry attempts in scope.");
    expect(html).not.toContain("clear the bucket filter");
  });

  test("renders model_drift alerts, cohort subtitle titles, exceeds-cap throughput mark, and honest codex_exec/antigravity/active-days states", () => {
    const cohortsHtml = renderModels({
      initialTab: "cohorts",
      data: {
        ...SAMPLE_DATA,
        model_drift: [
          {
            harness: "claude-code",
            model: "claude-opus-5-5",
            recent_tasks: 45,
            prior_tasks: 90,
            recent_error_rate: 7.5,
            prior_error_rate: 1.5,
            recent_tool_fail_rate: 6.2,
            prior_tool_fail_rate: 2.1,
            drift_alert: 1,
          },
        ],
      },
    });
    expect(cohortsHtml).toContain("Model reliability drift");
    expect(cohortsHtml).toContain("Drift alert");
    expect(cohortsHtml).toContain("1 active drift alert");
    expect(cohortsHtml).toContain(
      'title="Codex exec · Medium effort · Priority tier"',
    );

    const codexDailyHtml = renderModels({
      initialTab: "daily",
      ctx: { filters: { ...FILTERS, harness: "codex_exec" } },
    });
    expect(codexDailyHtml).toContain(
      "Structural clean share — Unscored (headless)",
    );
    expect(codexDailyHtml).not.toContain("Structural clean share (0–100%)");

    const agyDailyHtml = renderModels({
      initialTab: "daily",
      data: {
        ...SAMPLE_DATA,
        kpi: [
          {
            ...SAMPLE_DATA["kpi"]![1]!,
            harness: "",
            reasoning_tokens: 0,
            delegated_tasks: 81,
            subagent_tokens: 0,
            subagent_token_share: 0,
          },
        ],
      },
      ctx: { filters: { ...FILTERS, harness: "antigravity-cli" } },
    });
    expect(agyDailyHtml).toContain("Not split");
    expect(agyDailyHtml).toContain("Not emitted");
    expect(agyDailyHtml).not.toContain("0.0% of total tokens");
    expect(agyDailyHtml).not.toContain("0 tokens");

    const activeDailyHtml = renderModels({
      initialTab: "daily",
      ctx: { filters: { ...FILTERS, window_mode: "active" } },
    });
    expect(activeDailyHtml).toContain("Prior 42 active days");
    expect(activeDailyHtml).toContain("Prior 42 active-day avg");
    expect(activeDailyHtml).toContain("No 42-active-day prior");
    expect(activeDailyHtml).not.toContain("Prior 42d");
    expect(activeDailyHtml).not.toContain("No 42d prior");

    const cappedTpsHtml = renderModels({
      initialTab: "provider",
      data: {
        ...SAMPLE_DATA,
        provider_latency: [
          ...SAMPLE_DATA["provider_latency"]!,
          {
            model: "gemini-4-hydrogen-tiered-high",
            calls: 100,
            rated_calls: 100,
            failed: 0,
            error_rate: 0,
            disconnects: 0,
            mismatched_response_model: 0,
            ttft_p50: 0.6,
            ttft_p95: 1.4,
            p50: 2.0,
            p95: 4.0,
            output_rate: 2305,
            enough_calls: 1,
            enough_rate_calls: 1,
            enough_gen_calls: 1,
          },
        ],
      },
    });
    expect(cappedTpsHtml).toContain("2305 tok/s");
    expect(cappedTpsHtml).toContain('aria-label="exceeds bar scale"');
  });
});
