import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Filters, Registry, Row } from "../contracts";
import { ViewContext, type ViewContextValue } from "../components";
import Tools from "./Tools";
import {
  buildCategoryItems,
  buildDonutSlices,
  classifyEnvDirection,
  compactStateLabel,
  findHarnessRatePockets,
  formatMcpScope,
  formatMcpServerLabel,
  formatMcpTransport,
  niceFineRateMax,
  niceHarnessName,
  niceScaleCeiling,
} from "./tools-helpers";
import {
  readInitialLookupQuery,
  resolveLoopScope,
  sortLoopRows,
  ToolsLookupSection,
} from "./tools-lookup";
import { buildSignaturesHref, ToolsRankingSection } from "./tools-ranking";

const registry = {
  signals: [
    {
      signal: "tools.failure_rate",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Tool failure rate",
      question: "How often do tool calls fail?",
      unit: "percent",
      formula: "failed / explicit",
    },
    {
      signal: "tools.env_failures",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Environment failures",
      question: "How often do environment blocks occur?",
      unit: "percent",
      formula: "env_failures / tool_calls",
    },
    {
      signal: "tools.calls",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Tool calls",
      question: "How many tool calls ran?",
      unit: "count",
      formula: "count()",
    },
    {
      signal: "tools.error_category",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Error categories",
      question: "Which error categories drive failures?",
      unit: "percent",
      formula: "category / total",
    },
  ],
  harnesses: [
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex_exec", label: "Codex exec", enabled: 1 },
  ],
  support: [],
  routes: [],
  strays: [],
  exclusions: [],
  hidden: [],
} as unknown as Registry;

const filters: Filters = {
  start: "2026-11-25T00:00:00.000Z",
  end: "2026-12-10T00:00:00.000Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  window_mode: "calendar",
};

const ctx: ViewContextValue = {
  registry,
  contributions: {},
  filters,
  minRateN: 20,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id, next) =>
    `/${id}${next?.harness ? `?harness=${next.harness}` : ""}`,
  navigate: () => {},
  errors: {},
};

describe("Tools UX helpers", () => {
  test("never uses 'Steady' and renders human harness and MCP labels", () => {
    expect(compactStateLabel("persistent_flat")).toBe("Stable");
    expect(classifyEnvDirection(0.6, 0.65).label).toBe("Stable");
    expect(classifyEnvDirection(0.5, 1.5).label).toBe("Improving");
    expect(classifyEnvDirection(2.0, 0.8).label).toBe("Worsening");
    expect(niceHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(formatMcpTransport("claudeai-proxy")).toBe("Claude.ai proxy");
    expect(formatMcpTransport("stdio")).toBe("stdio");
    expect(formatMcpTransport("http")).toBe("HTTP");
    expect(formatMcpScope("claudeai")).toBe("Claude.ai");
    expect(
      formatMcpServerLabel(
        "claudeai-proxy / claudeai",
        "claudeai-proxy",
        "claudeai",
      ),
    ).toBe("Claude.ai proxy");
  });

  test("caps category table and donut slices 1:1 at 8 (top 7 + minor tail)", () => {
    const raw: Row[] = Array.from({ length: 10 }, (_, idx) => ({
      error_category: `cat_${idx}`,
      failures: 100 - idx * 9,
      tasks: 20 - idx,
      share_rate: 10,
      harnesses: "oh-my-pi, claude-code",
      last_seen: "2026-12-09 10:00:00",
    }));
    const { items, totalFailures } = buildCategoryItems(raw);
    const slices = buildDonutSlices(items);
    expect(items.length).toBe(8);
    expect(slices.length).toBe(8);
    expect(totalFailures).toBe(595);
    expect(items[7]?.key).toBe("__minor__");
    expect(items[7]?.label).toBe("Minor categories (3)");
    expect(slices[7]?.key).toBe("__minor__");
  });

  test("enforces both tasks >= minRateN and explicit >= minRateN for Best/Worst pockets", () => {
    const kpiRows: Row[] = [
      { harness: "", explicit_outcome_calls: 1000, failure_rate: 2.5 },
      {
        harness: "codex_cli_rs",
        explicit_outcome_calls: 26,
        failure_rate: 0.0,
        failed_tool_calls: 0,
        tasks: 2,
      },
      {
        harness: "oh-my-pi",
        explicit_outcome_calls: 500,
        failure_rate: 1.2,
        failed_tool_calls: 6,
        tasks: 40,
      },
      {
        harness: "codex_exec",
        explicit_outcome_calls: 500,
        failure_rate: 4.4,
        failed_tool_calls: 22,
        tasks: 50,
      },
    ];
    const pockets = findHarnessRatePockets(kpiRows, 20);
    expect(pockets.best?.label).toBe("Oh-My-Pi");
    expect(pockets.worst?.label).toBe("Codex exec");
    expect(niceFineRateMax([1.6], 2)).toBe(2);
    expect(niceFineRateMax([2.1], 2)).toBe(2.5);
    expect(niceScaleCeiling(705, 5)).toBe(800);
  });
});

describe("Tools UX rendering", () => {
  const sampleData: Record<string, Row[]> = {
    trend: [
      {
        trend_state: "improving_partial",
        recent_rate: 2.4,
        prior_rate: 3.5,
        recent_den: 59379,
        recent_env_failure_rate: 0.55,
        prior_env_failure_rate: 1.46,
      },
    ],
    kpi: [
      {
        harness: "",
        tasks: 1970,
        tool_calls: 59769,
        explicit_outcome_calls: 59691,
        failed_tool_calls: 1421,
        failure_rate: 2.38,
        error_burst_tasks: 123,
        error_burst_rate: 6.24,
        edit_ping_pong_tasks: 28,
        edit_ping_pong_rate: 1.42,
        failure_recovery_seconds: 3804.2,
        failure_recovery_tokens: 95210292,
        env_failure_calls: 333,
        env_failure_tasks: 192,
        env_failure_rate: 0.56,
        env_friction_next_tasks: 29,
        build_compile_errors: 32,
      },
      {
        harness: "oh-my-pi",
        tasks: 257,
        tool_calls: 10874,
        explicit_outcome_calls: 10796,
        failed_tool_calls: 139,
        failure_rate: 1.29,
        error_burst_tasks: 7,
        error_burst_rate: 2.72,
        failure_recovery_seconds: 1221.9,
        failure_recovery_tokens: 35350933,
        env_failure_calls: 95,
        env_failure_rate: 0.87,
      },
      {
        harness: "codex_exec",
        tasks: 434,
        tool_calls: 20733,
        explicit_outcome_calls: 20733,
        failed_tool_calls: 895,
        failure_rate: 4.32,
        error_burst_tasks: 91,
        error_burst_rate: 20.97,
        failure_recovery_seconds: 707.7,
        failure_recovery_tokens: 13168914,
        env_failure_calls: 129,
        env_failure_rate: 0.62,
      },
    ],
    daily: [
      {
        day: "2026-11-26",
        tasks: 4,
        tool_calls: 6,
        explicit_outcome_calls: 6,
        failed_tool_calls: 1,
        env_failure_calls: 0,
        build_compile_errors: 0,
        failure_rate: 16.67,
        env_failure_rate: 0,
      },
      {
        day: "2026-12-02",
        tasks: 124,
        tool_calls: 9376,
        explicit_outcome_calls: 9370,
        failed_tool_calls: 400,
        env_failure_calls: 26,
        build_compile_errors: 28,
        failure_rate: 4.27,
        env_failure_rate: 0.28,
      },
    ],
    error_categories: [
      {
        error_category: "other_error",
        failures: 840,
        tasks: 338,
        share_rate: 52.6,
        harnesses: "oh-my-pi, codex_exec",
        last_seen: "2026-12-09 20:29:48",
      },
    ],
    by_tool: [
      {
        harness: "oh-my-pi",
        tool: "edit",
        mcp_server_name: "",
        calls: 354,
        explicit: 348,
        failed: 65,
        failure_rate: 18.68,
        failed_tasks: 16,
        p95_duration_ms: 579,
        total_rows: 71,
      },
    ],
    signatures: [
      {
        harness: "oh-my-pi",
        tool: "read",
        error_category: "path_not_found",
        signature: "file does not exist",
        occurrences: 85,
        tasks: 36,
        sessions: 33,
        example_session: "f7507d2a-380a-404d-8774-35dd21fdba3a",
        total_rows: 698,
      },
    ],
    repeated_calls: [
      {
        harness: "oh-my-pi",
        example_session: "01a22eaf-cb11-74be-825e-aac638d655ec",
        tool: "edit",
        command: "",
        attempts: 2,
        longest_run: 2,
        failed: 1,
        started: "2026-12-01 14:19:22",
        total_rows: 190,
      },
    ],
    env_by_host: [
      {
        host_name: "unknown",
        project_bucket: "oh-my-pi-config",
        bucket_class: "config_tooling",
        tool_calls: 62,
        env_failures: 62,
        env_failure_rate: 100,
        permission_sandbox: 62,
        env_missing: 0,
        path_not_found: 0,
        timeout_oom: 0,
        build_compile: 0,
        host_sandbox_denied: 0,
        host_sandbox_outcomes: 0,
        total_rows: 21,
      },
    ],
  };

  test("omits raw tokens, View as table, contributor strip, Steady, and redundant filler across all tabs", () => {
    const pages = (["daily", "errors", "tools", "lookup"] as const).map((tab) =>
      renderToStaticMarkup(
        <ViewContext.Provider value={ctx}>
          <Tools data={sampleData} initialTab={tab} />
        </ViewContext.Provider>,
      ),
    );
    const hostsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection data={sampleData} initialSubTab="hosts" />
      </ViewContext.Provider>,
    );
    const allHtml = [...pages, hostsHtml].join("\n");
    expect(allHtml).toContain("Oh-My-Pi");
    expect(allHtml).not.toContain("(omp)");
    expect(allHtml).not.toContain("View as table");
    expect(allHtml).not.toContain("Data from");
    expect(allHtml).not.toContain("Steady");
    expect(allHtml).not.toContain("Lower concentration is better");
    expect(allHtml).not.toContain("Click any column header to sort");
    expect(allHtml).not.toContain("Edit ping-pong");
    expect(allHtml).not.toContain("Env follow-ups");
    expect(allHtml).toContain("Unattributed host");
    expect(allHtml).toContain("of 698 distinct signatures");
    expect(allHtml).toContain("of 71 tool-harness pairs");
    expect(pages[0]).toContain("Low sample (&lt; 20 calls)");
    expect(pages[0]).toContain("Lower is better ↓");
    expect(pages[0]).toContain('class="toolbar-scope-note"');
    expect(pages[0]).toContain("Baseline: 14d vs. prior 42d");
    expect(pages[0]).toContain(
      '<span class="highlight-kicker">Tool failure rate</span>',
    );
    expect(pages[0]).toContain(
      '<span class="highlight-kicker">Environment failures</span>',
    );
    expect(pages[0]).toContain(
      '<span class="highlight-kicker">Error bursts</span>',
    );
    expect(pages[0]).toContain(
      '<span class="highlight-kicker">Recovery overhead</span>',
    );
    expect(pages[0]).toContain('<dt class="highlight-meta-dt">Selected</dt>');
    expect(pages[0]).toContain("hover-tip-dotted");
    expect(pages[0]).toContain("Repeat loops");
    expect(pages[0]).toContain("Signatures");
  });

  test("FailureHighlightCard hero reflects selected-range kpi.failure_rate when timeframe diverges from 14d trend", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Tools
          data={{
            ...sampleData,
            kpi: [
              {
                ...sampleData["kpi"]![0]!,
                failure_rate: 3.4,
                explicit_outcome_calls: 25_000,
                failed_tool_calls: 850,
              },
              ...sampleData["kpi"]!.slice(1),
            ],
            trend: [
              {
                ...sampleData["trend"]![0]!,
                recent_rate: 2.2,
                prior_rate: 2.9,
              },
            ],
          }}
          initialTab="daily"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain('<div class="highlight-hero">3.4%</div>');
    expect(html).toContain("2.9% (−0.7 pp)");
  });

  test("Repeated call loops defaults to failed-only sorted by failed DESC, longestRun DESC, attempts DESC and falls back when 0 failing", () => {
    const loopRows: Row[] = [
      {
        harness: "claude-code",
        example_session: "sess-benign-poll",
        tool: "read",
        command: "",
        attempts: 12,
        longest_run: 10,
        failed: 0,
        started: "2026-12-09 10:00:00",
        total_rows: 4,
      },
      {
        harness: "oh-my-pi",
        example_session: "sess-fail-tie-low",
        tool: "edit",
        command: "",
        attempts: 4,
        longest_run: 3,
        failed: 2,
        started: "2026-12-09 10:05:00",
        total_rows: 4,
      },
      {
        harness: "oh-my-pi",
        example_session: "sess-fail-tie-high",
        tool: "bash",
        command: "pytest",
        attempts: 6,
        longest_run: 4,
        failed: 2,
        started: "2026-12-09 10:06:00",
        total_rows: 4,
      },
      {
        harness: "codex_exec",
        example_session: "sess-fail-top",
        tool: "bash",
        command: "npm test",
        attempts: 5,
        longest_run: 3,
        failed: 5,
        started: "2026-12-09 10:07:00",
        total_rows: 4,
      },
    ];
    const sorted = sortLoopRows(loopRows);
    expect(sorted.map((r) => r.exampleSession)).toEqual([
      "sess-fail-top",
      "sess-fail-tie-high",
      "sess-fail-tie-low",
      "sess-benign-poll",
    ]);

    const failedScoped = resolveLoopScope(loopRows, "failed_only");
    expect(failedScoped.effectiveScope).toBe("failed_only");
    expect(failedScoped.scopedRows).toHaveLength(3);

    const failedOnlyHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection
          data={{ ...sampleData, repeated_calls: loopRows }}
          initialSubTab="loops"
        />
      </ViewContext.Provider>,
    );
    expect(failedOnlyHtml).toContain("Failed loops only");
    expect(failedOnlyHtml).toContain("All loops (incl. 0-failed)");
    expect(failedOnlyHtml).toContain("sess-fail-top");
    expect(failedOnlyHtml).not.toContain("sess-benign-poll");
    expect(failedOnlyHtml).toContain(
      'href="/session?harness=codex_exec&amp;session=sess-fail-top&amp;tab=calls&amp;from=tools&amp;outcome=failed"',
    );

    const allLoopsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection
          data={{ ...sampleData, repeated_calls: loopRows }}
          initialSubTab="loops"
          initialLoopScope="all"
        />
      </ViewContext.Provider>,
    );
    expect(allLoopsHtml).toContain("sess-benign-poll");
    expect(allLoopsHtml).toContain(
      'href="/session?harness=claude-code&amp;session=sess-benign-poll&amp;tab=calls&amp;from=tools"',
    );

    const zeroFailingHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection
          data={{ ...sampleData, repeated_calls: [loopRows[0]!] }}
          initialSubTab="loops"
        />
      </ViewContext.Provider>,
    );
    expect(zeroFailingHtml).toContain(
      "No failing loops in the selected range — showing all 1 loops (incl. 0-failed).",
    );
    expect(zeroFailingHtml).toContain("sess-benign-poll");
  });

  test("Recurring signatures renders Expand/Collapse toggle, Copy button, smart session links, and supports initial query filter", () => {
    const longSig =
      "ModuleNotFoundError: No module named 'pydantic_settings' while importing app.config.loader";
    const sigData: Record<string, Row[]> = {
      ...sampleData,
      signatures: [
        {
          harness: "oh-my-pi",
          tool: "bash",
          error_category: "env_missing",
          signature: longSig,
          occurrences: 14,
          tasks: 6,
          sessions: 4,
          example_session: "f7507d2a-380a-404d-8774-35dd21fdba3a",
          total_rows: 2,
        },
        {
          harness: "claude-code",
          tool: "read",
          error_category: "path_not_found",
          signature: "file does not exist",
          occurrences: 5,
          tasks: 3,
          sessions: 2,
          example_session: "11111111-2222-3333-4444-555555555555",
          total_rows: 2,
        },
      ],
    };

    const collapsedHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection data={sigData} initialSubTab="signatures" />
      </ViewContext.Provider>,
    );
    expect(collapsedHtml).toContain("tools-sig-cell");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain(">Expand<");
    expect(collapsedHtml).toContain('aria-label="Copy full signature"');
    expect(collapsedHtml).toContain(
      'href="/session?harness=oh-my-pi&amp;session=f7507d2a-380a-404d-8774-35dd21fdba3a&amp;tab=calls&amp;from=tools&amp;outcome=failed"',
    );

    const expandedHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection
          data={sigData}
          initialSubTab="signatures"
          initialExpandedSignatures={["oh-my-pi-bash-0"]}
        />
      </ViewContext.Provider>,
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain(">Collapse<");
    expect(expandedHtml).toContain("tools-sig-text is-expanded");

    expect(readInitialLookupQuery(undefined, "?tab=lookup&q=bash")).toBe(
      "bash",
    );
    const filteredHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsLookupSection
          data={sigData}
          initialSubTab="signatures"
          initialQuery="bash"
        />
      </ViewContext.Provider>,
    );
    expect(filteredHtml).toContain("pydantic_settings");
    expect(filteredHtml).not.toContain("file does not exist");
  });

  test("McpPanel renders lens toggle and search input, and tool drawers link to Recurring signatures", () => {
    const rankingData: Record<string, Row[]> = {
      ...sampleData,
      by_mcp_tool: [
        {
          harness: "claude-code",
          mcp_server_name: "github",
          top_tool: "mcp__github__get_issue",
          calls: 80,
          explicit: 80,
          failed: 12,
          failure_rate: 15.0,
          failed_tasks: 5,
          p95_duration_ms: 920,
          distinct_tools: 3,
          tool_breakdown: "get_issue (10), list_prs (2)",
        },
      ],
      mcp_connections: [],
    };
    expect(buildSignaturesHref(ctx.viewHref, filters, "edit")).toBe(
      "/tools?tab=lookup&q=edit",
    );

    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <ToolsRankingSection
          data={rankingData}
          initialMcpLens="rate"
          initialExpandedKeys={[
            "oh-my-pi--edit",
            "claude-code-github-mcp__github__get_issue",
          ]}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain(
      'aria-label="Filter MCP servers by name or harness"',
    );
    expect(html).toContain("By failed calls");
    expect(html).toContain("By failure rate");
    expect(html).toContain("Failure rate (0–");
    expect(html).toContain("View signatures →");
    expect(html).toContain('href="/tools?tab=lookup&amp;q=edit"');
    expect(html).toContain('href="/tools?tab=lookup&amp;q=github"');
  });

  test("Daily trajectories renders window-matched unfiltered tool calls in ChartScopeBadge", () => {
    const scopedData: Record<string, Row[]> = {
      ...sampleData,
      trend: [
        {
          ...sampleData["trend"]![0],
          unfiltered_tool_calls: 120_000,
        },
      ],
      daily: [
        {
          day: "2026-12-09",
          tasks: 120,
          tool_calls: 4000,
          explicit_outcome_calls: 3900,
          failed_tool_calls: 78,
          env_failure_calls: 20,
          failure_rate: 2.0,
          env_failure_rate: 0.5,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Tools data={scopedData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("3,900 of 120K tool calls");
  });
});
