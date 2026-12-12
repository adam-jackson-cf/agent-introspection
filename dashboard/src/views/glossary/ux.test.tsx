import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Registry } from "../../contracts";
import { hiddenSignals } from "../../harness-scope";
import { Glossary } from ".";
import {
  TREND_THRESHOLD_RULES,
  buildRankedSearchResults,
  buildSupportBySignal,
  computeSummaryMetrics,
  conceptAnchorId,
  CORE_CONCEPTS,
  enabledHarnessSet,
  humanizeRegistryText,
  humanizeRouteName,
  summarizeFormula,
} from "./catalog";
import { SignalLineageSection } from "./lineage";
import { SIGNAL_SUMMARIES } from "./summaries";

const sampleRegistry: Registry = {
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
  ],
  signals: [
    {
      signal: "context.cache_cliffs",
      view: "context",
      view_title: "Context",
      title: "Cache cliffs",
      question: "How often do tasks hit a sharp prompt-cache drop?",
      unit: "%",
      formula:
        "100 × tasks with `cache_cliff = 1` over `daily_anchor_rollups`.",
      scope: "harness",
    },
    {
      signal: "usage.input_tokens",
      view: "context",
      view_title: "Context",
      title: "Input tokens",
      question: "How many input tokens are sent including cached reads?",
      unit: "tokens",
      formula: "Σ `input_tokens`. Includes cache reads for every producer.",
      scope: "harness",
    },
    {
      signal: "pipeline.loader_refresh",
      view: "pipeline",
      view_title: "Pipeline",
      title: "Loader refresh",
      question: "Are refreshable loaders running without errors?",
      unit: "status",
      formula:
        "`system.view_refreshes` status, last success time, and exception.",
      scope: "system",
    },
  ],
  support: [
    {
      signal: "context.cache_cliffs",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.usage",
      alignment: "aligned",
      note: "From `api_request` logs with `cache_creation_5m_tokens`.",
    },
    {
      signal: "context.cache_cliffs",
      harness: "oh-my-pi",
      harness_label: "omp",
      route: "omp.chat",
      alignment: "differs",
      note: "omp reports aggregate `gen_ai.usage.cache_creation.input_tokens`.",
    },
    {
      signal: "usage.input_tokens",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.usage",
      alignment: "aligned",
      note: "Summed from `input_tokens`.",
    },
    {
      signal: "usage.input_tokens",
      harness: "oh-my-pi",
      harness_label: "omp",
      route: "omp.chat",
      alignment: "not emitted",
      note: "Not yet emitted.",
    },
  ],
  routes: [
    {
      route: "claude.usage",
      harness: "claude-code",
      harness_label: "Claude Code",
      source: "logs",
      match: "event_name = 'api_request'",
      expect: "rows",
      description: "`api_request` log emitted by `claude-code`.",
    },
    {
      route: "omp.chat",
      harness: "oh-my-pi",
      harness_label: "omp",
      source: "spans",
      match: "name = 'chat'",
      expect: "rows",
      description: "`chat` span emitted by `oh-my-pi`.",
    },
  ],
  strays: [],
  exclusions: [
    {
      signal: "pipeline.guardian_probe",
      view: "pipeline",
      title: "Guardian probe noise",
      missing: "omp, Claude Code",
      reason:
        "Guardian probe events (`codex.guardian_probe_comparison`, excluded by `select_logs.sql`) are excluded.",
    },
  ],
  hidden: [],
};

describe("Glossary UX helpers and humanization", () => {
  test("humanizes SQL identifiers, enums, filenames, and harness codes without leaks", () => {
    const cleaned = humanizeRegistryText(
      "From `introspection.prompt_labels` (`V_GREEN_FULL_GATE`, `codex_exec`, `select_logs.sql`, `persistent_flat`, `count()`).",
    );
    expect(cleaned).toContain("prompt labels");
    expect(cleaned).toContain("Full gate green");
    expect(cleaned).toContain("Codex exec");
    expect(cleaned).toContain("log-selection sanitization policy");
    expect(cleaned).toContain("Stable");
    expect(cleaned).not.toContain("_");
    expect(cleaned).not.toContain("`");
    expect(cleaned).not.toContain("Steady");
    expect(humanizeRouteName("omp.chat")).toBe("Model chat span");
    expect(
      summarizeFormula(
        "system.view_refreshes status",
        "pipeline.loader_refresh",
      ),
    ).toBe("Loader status, last run, and errors");
    for (const [key, summary] of Object.entries(SIGNAL_SUMMARIES)) {
      expect(
        summary.length,
        `${key} summary exceeds 40 chars`,
      ).toBeLessThanOrEqual(40);
    }
  });

  test("core concepts use Stable (never Steady) and have zero raw harness codes", () => {
    for (const concept of CORE_CONCEPTS) {
      const full = `${concept.title} ${concept.shortSummary} ${concept.summary} ${concept.detail}`;
      expect(full).not.toContain("Steady");
      expect(full).not.toContain("codex_exec");
      expect(full).not.toContain("Pipeline");
    }
    const bucketConcept = CORE_CONCEPTS.find(
      (c) => c.id === "term-bucket-class",
    );
    expect(bucketConcept?.detail).toContain("Code generation (default)");
    expect(bucketConcept?.detail).toContain("Prose generation");
    expect(bucketConcept?.detail).toContain("Sandbox & automation");
    expect(bucketConcept?.detail).toContain("Unattributed → Included");
  });

  test("core concepts document Token volume USD rationale and AE-19 threshold rules", () => {
    const tokenConcept = CORE_CONCEPTS.find((c) => c.id === "term-token-spend");
    expect(tokenConcept?.title).toBe("Token volume");
    expect(tokenConcept?.detail).toContain("diagnose session");

    const trendConcept = CORE_CONCEPTS.find(
      (c) => c.id === "term-longitudinal-trends",
    );
    expect(trendConcept?.detail).toContain("20 tasks");
    expect(trendConcept?.detail).toContain("14 active days");
    expect(trendConcept?.detail).toContain("alpha = 0.05");
    expect(trendConcept?.detail).toContain("95% Wilson");
    expect(trendConcept?.detail).toContain("1.4%");
    expect(TREND_THRESHOLD_RULES.length).toBeGreaterThanOrEqual(6);
  });

  test("instant search ranks exact and prefix title matches above body mentions with owning theme and snippets", () => {
    const supportBySignal = buildSupportBySignal(sampleRegistry.support);
    const hits = buildRankedSearchResults({
      registry: sampleRegistry,
      supportBySignal,
      query: "cache",
      viewFilter: "",
      alignmentFilter: "",
    });
    expect(hits.length).toBeGreaterThanOrEqual(3);
    expect(hits[0]?.title).toBe("Cache cliffs");
    expect(hits[0]?.themeLabel).toBe("Context");
    const bodyHit = hits.find((h) => h.title === "Input tokens");
    expect(bodyHit).toBeDefined();
    expect(bodyHit?.matchLabel).toBeNull();
    expect(bodyHit?.summary.toLowerCase()).toContain("cache");
    const conceptBodyHit = hits.find((h) => h.title === "Behavioral regime");
    expect(conceptBodyHit?.matchLabel).toBe("Definition");
    expect(conceptBodyHit?.matchSnippet).toContain("cache");
    expect(hits.indexOf(hits[0]!)).toBeLessThan(hits.indexOf(bodyHit!));
  });

  test("computes reconciled summary metrics and excludes disabled harnesses", () => {
    const m = computeSummaryMetrics(sampleRegistry);
    expect(m.totalSignals).toBe(3);
    expect(m.harnessSignals).toBe(2);
    expect(m.systemSignals).toBe(1);
    expect(m.enabledHarnesses).toBe(2);
    expect(m.supportRows).toBe(4);
    expect(
      m.alignedRoutes +
        m.differsRoutes +
        m.notApplicableRoutes +
        m.notEmittedRoutes,
    ).toBe(4);
    expect(m.coverageGridCells).toBe(4);
    expect(m.conceptCount).toBe(22);
    expect(m.excludedCount).toBe(1);

    const withDisabled: Registry = {
      ...sampleRegistry,
      harnesses: [
        ...sampleRegistry.harnesses,
        { harness: "codex_cli_rs", label: "Codex CLI", enabled: 0 },
      ],
      support: [
        ...sampleRegistry.support,
        {
          signal: "context.cache_cliffs",
          harness: "codex_cli_rs",
          harness_label: "Codex CLI",
          route: "codex.turn",
          alignment: "not emitted",
          note: "Disabled harness row should be excluded.",
        },
      ],
    };
    const filteredMetrics = computeSummaryMetrics(withDisabled);
    expect(filteredMetrics.enabledHarnesses).toBe(2);
    expect(filteredMetrics.supportRows).toBe(4);
    expect(filteredMetrics.coverageGridCells).toBe(4);
    const enabledSupport = buildSupportBySignal(
      withDisabled.support,
      enabledHarnessSet(withDisabled),
    );
    expect(enabledSupport.get("context.cache_cliffs")?.length).toBe(2);

    // P2-S1: partially-emitted signal (aligned on claude-code, not emitted on oh-my-pi) stays visible;
    // wholly-unemitted signal (zero enabled harnesses emit it) is hidden.
    const partialHidden = hiddenSignals(sampleRegistry);
    expect(partialHidden).toEqual([]);

    const withWhollyUnemitted: Registry = {
      ...sampleRegistry,
      signals: [
        ...sampleRegistry.signals,
        {
          signal: "guard.decisions",
          view: "safety",
          view_title: "Safety",
          title: "Guard decisions",
          question: "How many guard decisions fired?",
          unit: "decisions",
          formula: "count()",
          scope: "harness",
        },
      ],
      support: [
        ...sampleRegistry.support,
        {
          signal: "guard.decisions",
          harness: "claude-code",
          harness_label: "Claude Code",
          route: "",
          alignment: "not emitted",
          note: "not instrumented",
        },
        {
          signal: "guard.decisions",
          harness: "oh-my-pi",
          harness_label: "omp",
          route: "",
          alignment: "not applicable",
          note: "no guard",
        },
      ],
    };
    const reconciled: Registry = {
      ...withWhollyUnemitted,
      hidden: hiddenSignals(withWhollyUnemitted),
    };
    expect(reconciled.hidden).toHaveLength(1);
    expect(reconciled.hidden[0]).toMatchObject({
      signal: "guard.decisions",
      missing: "Claude Code",
    });
    const reconciledMetrics = computeSummaryMetrics(reconciled);
    expect(reconciledMetrics.harnessSignals).toBe(3);
    expect(reconciledMetrics.visibleHarnessSignals).toBe(2);
    expect(reconciledMetrics.hiddenHarnessSignals).toBe(1);
    expect(reconciledMetrics.coverageGridCells).toBe(4);
  });
});

describe("Glossary UX rendering and lineage provenance", () => {
  test("renders summary strip, single-row toolbar, tabs, dual top-right popovers, and collapsed rows by default", () => {
    const html = renderToStaticMarkup(
      <Glossary registry={sampleRegistry} initialTab="signals" />,
    );
    expect(html).toContain('data-zone="head"');
    expect(html).toContain('data-zone="filters"');
    expect(html).toContain('data-zone="lookup"');
    expect(html).toContain('data-q="Q30"');
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("highlight-card");
    expect(html).toContain("highlight-head");
    expect(html).toContain("highlight-title");
    expect(html).toContain("highlight-hero");
    expect(html).toContain("highlight-meta-dl");
    expect(html).toContain("highlight-dl");
    expect(html).toContain("Active signals");
    expect(html).toContain("Harness coverage");
    expect(html).toContain("Pair alignment");
    expect(html).toContain("Core concepts");
    expect(html).not.toContain("gl-summary-");
    expect(html).toContain("How to read signal definitions");
    expect(html).toContain("About this registry");
    expect(html).toContain("Cache cliffs");
    expect(html).toContain("Health");
    expect(html).toContain("Alignment (2 harnesses)");
    expect(html).toContain("Full registry");
    expect(html).toContain("Not applicable");
    expect(html).toContain("Not emitted");
    expect(html).not.toContain('data-zone="lineage"');
    expect(html).not.toContain("gl-drawer-row");
    expect(html).not.toContain("Harnesses (of");
  });

  test("renders ordered-nodes SignalLineageSection with humanized route and zero raw codes", () => {
    const def = sampleRegistry.signals[0]!;
    const rows = sampleRegistry.support.filter((s) => s.signal === def.signal);
    const html = renderToStaticMarkup(
      <SignalLineageSection
        selectedDef={def}
        selectedSupportRows={rows}
        activeSupport={rows[0]!}
        activeRoute={sampleRegistry.routes[0]!}
        onSelectHarness={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('data-zone="lineage"');
    expect(html).toContain("Signal provenance");
    expect(html).toContain("1 · Source");
    expect(html).toContain("2 · Ingest");
    expect(html).toContain("3 · Facts store");
    expect(html).toContain("4 · Dashboard");
    expect(html).toContain("Open Context →");
    expect(html).not.toContain("claude.usage");
    expect(html).not.toContain("api_request");
  });

  test("renders plain-English trend classification threshold disclosure without AE-19 or excluded-signals intro in Core concepts tab (#246, #247, #249)", () => {
    const html = renderToStaticMarkup(
      <Glossary registry={sampleRegistry} initialTab="concepts" />,
    );
    expect(html).toContain("Token volume");
    expect(html).not.toContain(">Token spend<");
    expect(html).toContain("Trend classification thresholds");
    expect(html).not.toContain("AE-19");
    expect(html).not.toContain("Globally excluded signals are never collected");
    expect(html).toContain('id="trend-thresholds"');
    expect(html).toContain("20 tasks and 14 active days");
    expect(html).toContain("trailing 14 days against the prior 42 days");
    expect(html).toContain("Mann-Kendall");
    expect(html).toContain("alpha = 0.05");
    expect(html).toContain("95% Wilson confidence intervals");
    expect(html).toContain("30% relative AND at least 5 percentage points");
    expect(html).toContain("70% relative");
    expect(html).toContain("50% relative and lands at or below 5%");
    expect(html).toContain("1.4%");
    expect(html).toContain("+25%");
    expect(html).toContain("-20%");
    expect(html).toContain("-50%");
    expect(html).toContain("Episodic spike");
    expect(html).toContain("15% of active days");
    expect(html).toContain("3 days");
    expect(html).toContain("3x overall median");
    expect(html).toContain("+ 25 pp");
    expect(html).toContain("3.5 MAD");
    expect(html).toContain("8 pp");

    const excludedHtml = renderToStaticMarkup(
      <Glossary registry={sampleRegistry} initialTab="excluded" />,
    );
    expect(excludedHtml).toContain(
      "Globally excluded signals are never collected",
    );

    expect(conceptAnchorId("#trend-thresholds")).toBe("trend-thresholds");
    expect(conceptAnchorId("#term-longitudinal-trends")).toBe(
      "term-longitudinal-trends",
    );
    expect(conceptAnchorId("#other")).toBeNull();
  });
});
