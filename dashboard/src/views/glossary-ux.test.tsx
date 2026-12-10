import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Registry } from "../contracts";
import { Glossary } from "./Glossary";
import {
  buildRankedSearchResults,
  buildSupportBySignal,
  computeSummaryMetrics,
  CORE_CONCEPTS,
  enabledHarnessSet,
  humanizeRegistryText,
  humanizeRouteName,
  summarizeFormula,
} from "./glossary-helpers";
import { SignalLineageSection } from "./glossary-lineage";
import { SIGNAL_SUMMARIES } from "./glossary-summaries";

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
});
