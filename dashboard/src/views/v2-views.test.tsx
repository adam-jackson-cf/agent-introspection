import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CoverageNotice,
  FilterBar,
  RangeNotice,
  StageNav,
  ViewNav,
} from "../app-parts";
import { filterQuery, lastDays } from "../app-state";
import { ViewContext, type ViewContextValue } from "../components";
import type {
  FacetsResponse,
  Filters,
  Registry,
  Row,
  SnapshotCoverage,
  ViewId,
  ViewResponse,
} from "../contracts";
import { readLocation, VIEWS } from "../routes";
import { Glossary } from "./Glossary";

const registry = {
  signals: [
    {
      signal: "overview.theme_trends",
      scope: "harness",
      view: "overview",
      view_title: "Overview",
      title: "Theme and bucket trends",
      question: "Which themes are worsening?",
      unit: "percent",
      formula: "recent_rate / prior_rate",
    },
    {
      signal: "tools.project_bucket",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Project bucket attribution",
      question: "Which bucket?",
      unit: "count",
      formula: "project_bucket",
    },
    {
      signal: "tools.failure_rate",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Tool failure rate",
      question: "Failure rate?",
      unit: "percent",
      formula: "failed / explicit",
    },
    {
      signal: "guard.verification",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Verification runs",
      question: "Verified?",
      unit: "percent",
      formula: "verified / edited",
    },
    {
      signal: "guard.gate_bypass",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Gate bypass",
      question: "Bypassed?",
      unit: "count",
      formula: "gate_bypass",
    },
    {
      signal: "guard.policy_blocked",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Policy refusals",
      question: "Blocked?",
      unit: "count",
      formula: "policy_blocked",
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
    {
      signal: "intent.corrected",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Corrected tasks",
      question: "Corrected?",
      unit: "percent",
      formula: "corrected / labelled",
    },
    {
      signal: "usage.input_tokens",
      scope: "harness",
      view: "context",
      view_title: "Context",
      title: "Input tokens",
      question: "Input?",
      unit: "tokens",
      formula: "sum(input_tokens)",
    },
    {
      signal: "cost.trace_spend",
      scope: "harness",
      view: "cost",
      view_title: "Cost",
      title: "Trace spend",
      question: "How much did traces cost?",
      unit: "usd",
      formula: "sum(cost_usd)",
    },
    {
      signal: "pipeline.jev_decisions",
      scope: "system",
      view: "pipeline",
      view_title: "Pipeline",
      title: "Jev decisions",
      question: "How did prompt classification perform?",
      unit: "count",
      formula: "prompt_labels decisions",
    },
  ],
  harnesses: [
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
  ],
  support: [
    {
      signal: "tools.failure_rate",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.tool_calls",
      alignment: "aligned",
      note: "Mapped from tool execution spans.",
    },
  ],
  routes: [
    {
      route: "claude.tool_calls",
      harness: "claude-code",
      harness_label: "Claude Code",
      source: "spans",
      match: "name = 'tool'",
      expect: "rows",
      description: "Tool execution spans emitted by Claude Code.",
    },
  ],
  strays: [],
  exclusions: [
    {
      signal: "legacy.example",
      view: "tools",
      title: "Unemitted example signal",
      missing: "all harnesses",
      reason: "Retained only for documentation.",
    },
  ],
  hidden: [],
} as unknown as Registry;

const baseFilters: Filters = {
  start: "2026-09-14T00:00:00.000Z",
  end: "2026-09-28T00:00:00.000Z",
  harness: "",
  range: 14,
  window_mode: "calendar",
};

const viewContext: ViewContextValue = {
  registry,
  contributions: {},
  filters: baseFilters,
  minRateN: 20,
  sessionHref: (harness, session) =>
    `/session?harness=${harness}&session=${session}`,
  viewHref: (id, next) =>
    `/${id}${next?.project_bucket ? `?project_bucket=${next.project_bucket}` : ""}`,
  navigate: () => {},
  errors: {},
};

const viewOf = (id: ViewId) =>
  VIEWS.find((entry) => entry.id === id)!.component;

const renderView = (
  id: ViewId,
  data: Record<string, Row[]>,
  ctx: ViewContextValue = viewContext,
) => {
  const Component = viewOf(id);
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      <Component data={data} />
    </ViewContext.Provider>,
  );
};

const expectNoLegacyLabels = (html: string) => {
  expect(html).not.toContain("clean_completion");
  expect(html).not.toContain("quick_follow_up");
};

describe("Overview view", () => {
  test("renders server verdict, theme health, AE-19 human labels without snake_case leaks, and daily/tier panels", () => {
    const html = renderView("overview", {
      verdict: [
        {
          tone: "worsening",
          window_mode: "calendar",
          headline:
            "1 bucket worsening (14d vs. prior 42d); 0 episodic, 0 flat, 1 improving.",
          buckets_total: 2,
          worsening_emerging: 1,
          episodic_spike: 0,
          persistent_flat: 0,
          improving_partial: 0,
          improving_resolved: 1,
          insufficient_history: 0,
          tasks: 80,
          recent_tasks: 35,
          active_days: 14,
        },
      ],
      theme_health: [
        {
          view: "verification",
          theme_id: "TH-01",
          theme_label: "Verification",
          metric: "abandoned_red_rate",
          metric_label: "Abandoned red rate",
          window_mode: "calendar",
          active_days: 14,
          recent_active_days: 10,
          prior_active_days: 20,
          tasks: 80,
          recent_tasks: 35,
          prior_tasks: 45,
          recent_rate: 11.4,
          prior_rate: 6.2,
          rate_ratio: 1.84,
          trend_state: "worsening_emerging",
        },
        {
          view: "pipeline",
          theme_id: "TH-12",
          theme_label: "Telemetry Trust",
          metric: "host_missing_rate",
          metric_label: "Host missing rate",
          window_mode: "calendar",
          active_days: 14,
          recent_active_days: 10,
          prior_active_days: 20,
          tasks: 80,
          recent_tasks: 35,
          prior_tasks: 45,
          recent_rate: 2.0,
          prior_rate: 4.0,
          rate_ratio: 0.5,
          trend_state: "improving_partial",
        },
      ],
      trends: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          window_mode: "calendar",
          active_days: 14,
          recent_active_days: 10,
          prior_active_days: 20,
          tasks: 50,
          recent_tasks: 25,
          prior_tasks: 25,
          recent_failure_rate: 18.5,
          prior_failure_rate: 10.0,
          recent_verify_rate: 84.0,
          prior_verify_rate: 80.0,
          recent_correction_rate: 12.0,
          prior_correction_rate: 10.0,
          total_tokens: 4_500_000,
          recent_tokens_per_task: 90_000,
          prior_tokens_per_task: 80_000,
          rate_ratio: 1.85,
          trend_state: "worsening_emerging",
        },
        {
          project_bucket: "docs-site",
          bucket_class: "docs_planning",
          window_mode: "calendar",
          active_days: 14,
          recent_active_days: 8,
          prior_active_days: 15,
          tasks: 30,
          recent_tasks: 10,
          prior_tasks: 20,
          recent_failure_rate: 2.0,
          prior_failure_rate: 9.0,
          recent_verify_rate: 95.0,
          prior_verify_rate: 90.0,
          recent_correction_rate: 5.0,
          prior_correction_rate: 8.0,
          total_tokens: 1_200_000,
          recent_tokens_per_task: 40_000,
          prior_tokens_per_task: 50_000,
          rate_ratio: 0.22,
          trend_state: "improving_resolved",
        },
      ],
      daily: [
        {
          day: "2026-09-20",
          tasks: 12,
          failure_rate: 10.0,
          verify_rate: 80.0,
          total_tokens: 1_100_000,
          subagent_tokens: 200_000,
        },
      ],
      tier_summary: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          active_days: 14,
          tasks: 50,
          tool_calls: 200,
          edited_source_tasks: 30,
          corrected_next_den: 25,
          failure_rate: 12.5,
          verify_rate: 83.3,
          correction_rate: 8.0,
          total_tokens: 4_500_000,
          tokens_per_task: 90_000,
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-worsening");
    expect(html).toContain("1 bucket worsening (14d vs. prior 42d)");
    expect(html).toContain("Diagnostic theme health");
    expect(html).toContain("Abandoned red rate (Verification)");
    expect(html).toContain("Host missing rate (Telemetry Trust)");
    expect(html).toContain('href="/pipeline');
    expect(html).toContain("Codebase Quality");
    expect(html).toContain("TH-08 runs as a CLI diagnostic");
    expect(html).toContain("Worsening (emerging)");
    expect(html).toContain("Improving (resolved)");
    expect(html).toContain("Code repository");
    expect(html).toContain("Docs and planning");
    expect(html).toContain("18.5%");
    expect(html).toContain("84.0%");
    expect(html).toContain("1.85×");
    expect(html).toContain("Daily tasks and tokens");
    expect(html).toContain("4.5M");
    expect(html).toContain("90K");
    expect(html).toContain("Rate vs. prior (0..25%)");
    expect(html).toContain("Track: 0..25% scale");
    expect(html).not.toContain(">worsening_emerging<");
    expect(html).not.toContain(">improving_resolved<");
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain(">docs_planning<");
    expectNoLegacyLabels(html);
  });

  test("renders insufficient-history verdict and empty states cleanly", () => {
    const html = renderView("overview", {
      verdict: [
        {
          tone: "insufficient",
          window_mode: "active",
          headline:
            "Insufficient history in the selected scope (0 buckets in daily rollups).",
          buckets_total: 0,
          tasks: 0,
          active_days: 0,
        },
      ],
      theme_health: [],
      trends: [],
      daily: [],
      tier_summary: [],
    });
    expect(html).toContain("verdict-insufficient");
    expect(html).toContain("Insufficient history");
    expect(html).toContain("Comparator active days");
    expect(html).toContain("No project bucket trends in the selected scope.");
  });
});

describe("Verification view", () => {
  test("renders verdict, verify_depth human labels, vcs_diff, abandoned_tasks, and policy_denials", () => {
    const html = renderView("verification", {
      verdict: [
        {
          tone: "improving",
          window_mode: "calendar",
          headline: "Verification rate improved from 72.0% to 80.0%.",
          rate_ratio: 0.72,
          tasks: 40,
          recent_tasks: 20,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 40,
          edited_source_tasks: 30,
          verified_tasks: 24,
          verified_rate: 80.0,
          abandoned_red_verify: 3,
          abandoned_red_rate: 10.0,
          post_edit_vcs_diff: 18,
          vcs_diff_rate: 60.0,
          gate_bypasses: 2,
          gate_bypass_tasks: 2,
          zero_edit_verify_flakes: 1,
          policy_blocked_calls: 5,
          verify_calls: 64,
        },
      ],
      verify_depth: [
        {
          verify_depth: "V_GREEN_FULL_GATE",
          tasks: 20,
          edited_source_tasks: 20,
          share_rate: 66.7,
          corrected_n: 1,
          corrected_den: 20,
          corrected_rate: 5.0,
          abandoned_red_verify: 0,
        },
        {
          verify_depth: "V_NONE",
          tasks: 10,
          edited_source_tasks: 10,
          share_rate: 33.3,
          corrected_n: 4,
          corrected_den: 10,
          corrected_rate: 40.0,
          abandoned_red_verify: 0,
        },
      ],
      vcs_diff: [
        {
          post_edit_vcs_diff: 1,
          tasks: 18,
          share_rate: 60.0,
          corrected_n: 2,
          corrected_den: 18,
          corrected_rate: 11.1,
          abandoned_red_verify: 1,
        },
      ],
      abandoned_tasks: [
        {
          harness: "claude-code",
          session_id: "sess-12345678",
          task_id: "t-1",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          started: "2026-09-27T10:00:00Z",
          verify_depth: "V_RED",
          edit_calls: 4,
          verify_calls: 2,
          failed_tool_calls: 1,
          total_rows: 1,
        },
      ],
      policy_denials: [
        {
          harness: "oh-my-pi",
          tool: "bash",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          denied: 5,
          tasks: 3,
          last_seen: "2026-09-27T11:00:00Z",
          total_rows: 1,
        },
      ],
      verification_kinds: [
        {
          kind: "unit_test",
          harness: "claude-code",
          runs: 25,
          explicit: 25,
          failed: 3,
          failed_rate: 12.0,
          p50_ms: 420,
          p95_ms: 2500,
          caught: 2,
          tasks: 14,
          last_seen: "2026-09-27T11:30:00Z",
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 10,
          edited_source_tasks: 8,
          verified_tasks: 6,
          abandoned_red_verify: 1,
          post_edit_vcs_diff: 5,
          verify_calls: 15,
          gate_bypasses: 1,
          policy_blocked_calls: 2,
          verify_rate: 75.0,
          vcs_diff_rate: 62.5,
          abandoned_red_rate: 12.5,
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-improving");
    expect(html).toContain('data-columns="3"');
    expect(html).toContain("Post-edit diff");
    expect(html).toContain("60.0%");
    expect(html).toContain("62.5%");
    expect(html).not.toContain("Blank pending");
    expect(html).toContain("Full gate green");
    expect(html).toContain("No verification");
    expect(html).toContain("Failed verification");
    expect(html).toContain("Diff checked");
    expect(html).toContain("Inspect sess…5678");
    expect(html).toContain("Shell bash");
    expect(html).toContain("420 ms");
    expect(html).toContain("2.5 s");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain(">V_GREEN_FULL_GATE<");
    expect(html).not.toContain(">V_NONE<");
    expect(html).not.toContain(">V_RED<");
    expect(html).not.toContain(">code_repo<");
    expectNoLegacyLabels(html);
  });
});

describe("Instruction view", () => {
  test("renders verdict, compact 5-KPI strip, human load kinds, targets, and bucket compliance", () => {
    const html = renderView("instruction", {
      verdict: [
        {
          tone: "flat",
          window_mode: "calendar",
          headline: "Ignored instruction rate steady at 6.5% vs. 6.2% prior.",
          rate_ratio: 1.05,
          tasks: 90,
          recent_tasks: 40,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 90,
          instruction_load_calls: 135,
          corrected_next_den: 46,
          ignored_instruction_tasks: 3,
          ignored_instruction_rate: 6.5,
          missed_context_tasks: 5,
          missed_context_rate: 10.9,
          total_compactions: 14,
          explicit_compactions: 9,
          inferred_compactions: 5,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 12,
          corrected_next_den: 8,
          instruction_load_calls: 19,
          ignored_instruction_rate: 12.5,
          missed_context_rate: 0.0,
          total_compactions: 3,
          explicit_compactions: 2,
          inferred_compactions: 1,
        },
      ],
      loads_by_kind: [
        {
          harness: "claude-code",
          load_kind: "skill",
          loads: 42,
          sessions: 18,
          unique_targets: 6,
          context_chars: 12400,
        },
        {
          harness: "oh-my-pi",
          load_kind: "hook_context",
          loads: 15,
          sessions: 7,
          unique_targets: 2,
          context_chars: 3200,
        },
        {
          harness: "claude-code",
          load_kind: "agents_doc",
          loads: 28,
          sessions: 21,
          unique_targets: 4,
          context_chars: 8100,
        },
      ],
      top_targets: [
        {
          load_kind: "claude_doc",
          target_name: "CLAUDE.md",
          loads: 30,
          sessions: 20,
          harnesses: "claude-code, oh-my-pi",
          context_chars: 18000,
          avg_context_chars: 600,
          last_seen: "2026-09-27T14:20:00Z",
        },
      ],
      by_bucket: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 60,
          instruction_load_calls: 90,
          loads_per_task: 1.5,
          corrected_next_den: 30,
          ignored_instruction_rate: 6.7,
          missed_context_rate: 10.0,
          compaction_count: 6,
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-flat");
    expect(html).toContain("grid-strip");
    expect(html).toContain('data-columns="5"');
    expect(html).toContain("Skill activation");
    expect(html).toContain("Hook context");
    expect(html).toContain("AGENTS.md read");
    expect(html).toContain("CLAUDE.md read");
    expect(html).toContain("Claude Code, omp");
    expect(html).toContain("Code repository");
    expect(html).toContain("Explicit compactions: 9");
    expect(html).toContain("Inferred compactions: 5");
    expect(html).toContain("Labelled prompts");
    expect(html).toContain("46 of 90 tasks (51.1%)");
    expect(html).not.toContain("(low label coverage)");
    expect(html).not.toContain(">hook_context<");
    expect(html).not.toContain(">agents_doc<");
    expect(html).not.toContain(">claude_doc<");
    expect(html).not.toContain(">code_repo<");
    expectNoLegacyLabels(html);
  });

  test("marks low label coverage in Instruction HeadContext when under 20%", () => {
    const html = renderView(
      "instruction",
      {
        kpi: [{ harness: "", tasks: 100, corrected_next_den: 12 }],
      },
      {
        ...viewContext,
        filters: {
          ...baseFilters,
          bucket_class: "all",
          include_unattributed: true,
        },
      },
    );
    expect(html).toContain("12 of 100 tasks (12.0%) (low label coverage)");
    expect(html).toContain("all categories + unattributed");
  });
});

describe("Tools view", () => {
  test("renders verdict, 5-KPI strip, error categories, signatures, repeats, and host environment table", () => {
    const html = renderView("tools", {
      verdict: [
        {
          tone: "worsening",
          window_mode: "calendar",
          headline: "Tool failure rate rose from 5.0% to 9.2%.",
          rate_ratio: 1.84,
          tasks: 120,
          recent_tasks: 55,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 120,
          tool_calls: 1500,
          failed_tool_calls: 138,
          failure_rate: 9.2,
          error_burst_tasks: 11,
          error_burst_rate: 9.2,
          edit_ping_pong_tasks: 4,
          env_failure_calls: 45,
          env_failure_tasks: 19,
          env_failure_rate: 3.0,
          failure_recovery_seconds: 24.5,
          failure_recovery_tokens: 4800,
          build_compile_errors: 17,
          env_friction_next_tasks: 6,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tool_calls: 200,
          failed_tool_calls: 18,
          failure_rate: 9.0,
          env_failure_calls: 6,
          env_failure_rate: 3.0,
          build_compile_errors: 3,
        },
      ],
      error_categories: [
        {
          error_category: "permission_sandbox",
          failures: 24,
          share_rate: 40.0,
          tasks: 12,
          harnesses: "claude-code, oh-my-pi",
          last_seen: "2026-09-27T15:00:00Z",
        },
        {
          error_category: "build_compile",
          failures: 17,
          share_rate: 28.3,
          tasks: 9,
          harnesses: "claude-code",
          last_seen: "2026-09-27T14:00:00Z",
        },
      ],
      by_tool: [
        {
          harness: "claude-code",
          tool: "mcp__github__list_prs",
          mcp_server_name: "github",
          calls: 40,
          failed: 6,
          explicit: 40,
          failure_rate: 15.0,
          failed_tasks: 4,
          p95_duration_ms: 820,
        },
      ],
      signatures: [
        {
          harness: "claude-code",
          tool: "bash",
          error_category: "timeout_oom",
          signature: "Command timed out after 120s",
          occurrences: 8,
          tasks: 5,
          sessions: 3,
          example_session: "tool-sess-99887766",
        },
      ],
      repeated_calls: [
        {
          harness: "oh-my-pi",
          example_session: "repeat-11223344",
          tool: "read",
          command: "src/index.ts",
          attempts: 4,
          longest_run: 3,
          failed: 0,
          started: "2026-09-27T13:00:00Z",
        },
      ],
      env_by_host: [
        {
          host_name: "mac-studio",
          project_bucket: "agent-introspection",
          bucket_class: "config_tooling",
          tool_calls: 300,
          env_failures: 12,
          env_failure_rate: 4.0,
          permission_sandbox: 7,
          env_missing: 2,
          path_not_found: 2,
          timeout_oom: 1,
          build_compile: 2,
          host_sandbox_denied: 5,
          host_sandbox_outcomes: 18,
        },
      ],
      mcp_connections: [
        {
          harness: "claude-code",
          server_name: "github",
          transport_type: "stdio",
          server_scope: "project",
          events: 20,
          failed: 2,
          failure_rate: 10.0,
          p50_duration_ms: 150,
          p95_duration_ms: 920,
          last_error_code: "ECONNREFUSED",
          last_seen: "2026-09-27T15:00:00Z",
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-worsening");
    expect(html).toContain('data-columns="5"');
    expect(html).toContain("Permission or sandbox");
    expect(html).toContain("Build or compile");
    expect(html).toContain("Timeout or out of memory");
    expect(html).toContain("Config and tooling");
    expect(html).toContain("Path not found");
    expect(html).toContain("MCP connections");
    expect(html).toContain("Top failing MCP servers");
    expect(html).toContain("ECONNREFUSED");
    expect(html).toContain("Inspect tool…7766");
    expect(html).toContain("Inspect repe…3344");
    expect(html).toContain("5 / 18");
    expect(html).not.toContain(">permission_sandbox<");
    expect(html).not.toContain(">build_compile<");
    expect(html).not.toContain(">timeout_oom<");
    expect(html).not.toContain(">config_tooling<");
    expectNoLegacyLabels(html);
  });

  test("reads by_mcp_tool directly when provided so MCP servers are not truncated by by_tool", () => {
    const html = renderView("tools", {
      by_tool: [
        {
          harness: "claude-code",
          tool: "bash",
          mcp_server_name: "",
          calls: 50,
          failed: 5,
          explicit: 50,
          failure_rate: 10.0,
          failed_tasks: 4,
          p95_duration_ms: 400,
        },
      ],
      by_mcp_tool: [
        {
          harness: "claude-code",
          tool: "mcp__linear__list_issues",
          mcp_server_name: "linear",
          calls: 15,
          failed: 3,
          explicit: 15,
          failure_rate: 20.0,
          failed_tasks: 2,
          p95_duration_ms: 610,
        },
      ],
    });
    expect(html).toContain("Linear (Claude Code)");
    expect(html).toContain("Shell bash (Claude Code)");
  });
});

describe("Models view", () => {
  test("renders verdict, 4-KPI strip, effort/tier labels, provider errors, delegation, and probes", () => {
    const html = renderView("models", {
      verdict: [
        {
          tone: "improving",
          window_mode: "calendar",
          headline: "Errored task rate improved from 8.4% to 4.1%.",
          rate_ratio: 0.49,
          tasks: 140,
          recent_tasks: 70,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 140,
          model_steps: 980,
          avg_duration_seconds: 52.3,
          errored_tasks: 6,
          errored_rate: 4.3,
          structural_clean_tasks: 126,
          structural_clean_rate: 90.0,
          delegated_tasks: 28,
          delegated_task_share_rate: 20.0,
          delegated_error_rate: 3.6,
          subagent_token_share: 25.0,
          subagent_tokens: 3_250_000,
          reasoning_tokens: 420000,
          delegations: 45,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 20,
          delegated_tasks: 4,
          structural_clean_rate: 90.0,
          errored_rate: 5.0,
          delegated_error_rate: 0.0,
          reasoning_tokens: 55000,
        },
      ],
      by_model_effort: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          effort: "xhigh",
          service_tier: "priority",
          tasks: 50,
          structural_clean_rate: 92.0,
          errored_rate: 2.0,
          duration_per_task: 48.0,
          total_tokens: 7_500_000,
          tokens_per_task: 150_000,
          reasoning_tokens: 210000,
          model_steps: 340,
        },
      ],
      provider_latency: [
        {
          model: "claude-opus-4",
          calls: 90,
          rated_calls: 90,
          error_rate: 1.11,
          disconnects: 1,
          mismatched_response_model: 0,
          p50: 3.4,
          p95: 12.2,
          ttft_p50: 0.9,
          ttft_p95: 2.1,
          output_rate: 54,
          output_rate_p50: 51,
          output_rate_p10: 29,
          tps_p50: 76,
          enough_calls: 1,
          enough_rate_calls: 1,
          enough_gen_calls: 1,
        },
      ],
      provider_errors: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          error_class: "rate_limit",
          n: 4,
          last_seen: "2026-09-27T11:30:00Z",
        },
      ],
      provider_retries: [
        {
          harness: "oh-my-pi",
          model: "claude-opus-4",
          kind: "api_error",
          events: 7,
          p50_seconds: 1.8,
          p95_seconds: 6.4,
          last_seen: "2026-09-27T11:35:00Z",
        },
      ],
      delegation_summary: [
        {
          harness: "oh-my-pi",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          sessions: 12,
          delegation_calls: 34,
          max_depth: 2,
          child_sessions: 19,
        },
      ],
      probe_summary: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          runs: 24,
          pass_rate: 95.8,
          avg_score: 0.94,
          proactive_pass_rate: 87.5,
          last_run_at: "2026-09-27T12:00:00Z",
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-improving");
    expect(html).toContain('data-columns="4"');
    expect(html).toContain("Extra high");
    expect(html).toContain("Priority");
    expect(html).toContain("Rate limit");
    expect(html).toContain("Provider retries");
    expect(html).toContain("Api error");
    expect(html).toContain("Code repository");
    expect(html).toContain("Tokens per task");
    expect(html).toContain("150K");
    expect(html).toContain("95.8%");
    expect(html).toContain("0.94");
    expect(html).not.toContain(">xhigh<");
    expect(html).not.toContain(">rate_limit<");
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain("Under the default Clean interactive scope");
    expect(html).not.toContain("Under the All classes interactive scope");
    expectNoLegacyLabels(html);
  });

  test("Provider retries empty state omits stale clear-bucket-filter hint", () => {
    const html = renderView(
      "models",
      { provider_retries: [] },
      {
        ...viewContext,
        filters: { ...baseFilters, bucket_class: "code_generation" },
      },
    );
    expect(html).toContain("Zero recorded retry attempts in scope.");
    expect(html).not.toContain("clear the bucket filter");
  });
});

describe("Context view", () => {
  test("renders verdict, 5-KPI strip, 5m/1h cache writes, compactions, duplicate re-reads, and uncached sessions", () => {
    const html = renderView("context", {
      verdict: [
        {
          tone: "episodic",
          window_mode: "calendar",
          headline: "Cache cliff rate spiked on 2 days before recovering.",
          rate_ratio: 1.42,
          tasks: 110,
          recent_tasks: 50,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 110,
          input_tokens: 9200000,
          uncached_input: 1200000,
          cached_input: 8000000,
          cache_hit_rate: 87.0,
          cache_cliff_tasks: 9,
          cache_cliff_rate: 8.2,
          cache_creation_input: 750000,
          cache_creation_5m_tokens: 500000,
          cache_creation_1h_tokens: 250000,
          total_compactions: 16,
          explicit_compactions: 11,
          inferred_compactions: 5,
          duplicate_exact_rereads: 23,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 22,
          input_tokens: 1500000,
          cached_input: 1300000,
          cache_creation_input: 120000,
          uncached_input: 200000,
          cache_hit_rate: 86.7,
          cache_cliff_rate: 9.1,
        },
      ],
      by_model: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          tasks: 80,
          input_tokens: 7100000,
          cache_hit_rate: 88.5,
          uncached_input: 815000,
          cache_creation_5m_tokens: 410000,
          cache_creation_1h_tokens: 190000,
          cache_cliff_rate: 42.5,
          total_compactions: 8,
          explicit_compactions: 5,
          inferred_compactions: 3,
          duplicate_exact_rereads: 14,
        },
      ],
      uncached_sessions: [
        {
          harness: "claude-code",
          session_id: "ctx-session-87654321",
          models: "claude-opus-4",
          uncached: 420000,
          cache_rate: 51.2,
          creation: 310000,
          output: 24000,
          operations: 38,
          last_seen: "2026-09-27T16:15:00Z",
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-episodic");
    expect(html).toContain('data-columns="5"');
    expect(html).toContain("Daily uncached input and cache cliff rates");
    expect(html).toContain("13.3%");
    expect(html).toContain("86.7%");
    expect(html).toContain("Cache cliff (0..50%)");
    expect(html).toContain("87.0%");
    expect(html).toContain("8.2%");
    expect(html).toContain("5-minute cache writes: 500K tokens");
    expect(html).toContain("1-hour cache writes: 250K tokens");
    expect(html).toContain("Explicit harness compactions: 11");
    expect(html).toContain("Inferred context-drop compactions: 5");
    expect(html).toContain("<strong>23</strong>");
    expect(html).toContain("across selected tasks");
    expect(html).toContain("410K");
    expect(html).toContain("190K");
    expect(html).toContain("Inspect ctx-…4321");
    expectNoLegacyLabels(html);
  });
});

describe("Friction view", () => {
  test("renders verdict, 3-KPI strip, regimes, friction targets, correction kinds, handoff dimensions, and tasks without snake_case leaks", () => {
    const html = renderView("friction", {
      verdict: [
        {
          tone: "worsening",
          window_mode: "calendar",
          headline: "Assistant correction rate rose from 7.5% to 13.0%.",
          rate_ratio: 1.73,
          tasks: 100,
          recent_tasks: 45,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 100,
          structural_clean_tasks: 86,
          structural_clean_rate: 86.0,
          corrected_next_den: 50,
          assistant_friction_next_tasks: 7,
          assistant_correction_rate: 14.0,
          env_friction_rate: 4.0,
          proactive_gap_next_den: 40,
          proactive_gap_next_tasks: 5,
          proactive_gap_rate: 12.5,
          interrupted_tasks: 6,
          interrupted_rate: 6.0,
          steered_tasks: 9,
          steered_rate: 9.0,
          ended_on_failed_tool_tasks: 3,
          ended_on_failed_tool_rate: 3.0,
          frustrated_rate: 4.0,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          corrected_next_den: 12,
          assistant_correction_rate: 16.7,
          correction_rate: 25.0,
          interrupted_tasks: 2,
          steered_tasks: 3,
          ended_on_failed_tool_tasks: 1,
        },
      ],
      regimes: [
        {
          behavioral_regime: "blind_unverified_edit",
          outcome_state: "corrected_frustrated",
          tasks: 8,
          share_rate: 8.0,
          corrected_den: 8,
          corrected_rate: 75.0,
        },
      ],
      friction_targets: [
        {
          friction_target: "environment_or_tooling",
          tasks: 9,
          share_rate: 18.0,
          corrected_n: 3,
          frustrated_n: 1,
        },
      ],
      correction_kinds: [
        {
          correction_kind: "ignored_instruction",
          tasks: 6,
          share_rate: 42.9,
          avg_rework_severity: 1.5,
        },
      ],
      handoff_and_specificity: [
        {
          dimension: "task_type",
          value: "bugfix",
          tasks: 18,
          share_rate: 36.0,
          corrected_den: 18,
          corrected_rate: 22.2,
        },
        {
          dimension: "handoff_intent",
          value: "redirect_fix",
          tasks: 11,
          share_rate: 22.0,
          corrected_den: 11,
          corrected_rate: 81.8,
        },
        {
          dimension: "prompt_specificity",
          value: "2",
          tasks: 20,
          share_rate: 40.0,
          corrected_den: 20,
          corrected_rate: 10.0,
        },
        {
          dimension: "rework_severity",
          value: "1",
          tasks: 14,
          share_rate: 28.0,
          corrected_den: 14,
          corrected_rate: 71.4,
        },
      ],
      tasks: [
        {
          harness: "claude-code",
          session_id: "fric-12345678",
          project_bucket: "agent-introspection",
          task_type: "bugfix",
          outcome_state: "corrected_frustrated",
          behavioral_regime: "blind_unverified_edit",
          friction_target_next: "assistant",
          correction_kind_next: "ignored_instruction",
          proactive_gap_next: 0.72,
          failed_tool_calls: 2,
          duration_seconds: 145,
          started: "2026-09-27T11:20:00Z",
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-worsening");
    expect(html).toContain('data-columns="3"');
    expect(html).toContain("Trend gate: Assistant corrections");
    expect(html).toContain("Interrupted tasks");
    expect(html).toContain("Steered tasks");
    expect(html).toContain("Daily assistant correction rate");
    expect(html).toContain("Blind unverified edit");
    expect(html).toContain("Corrected (frustrated)");
    expect(html).toContain("Environment or tooling");
    expect(html).toContain("Ignored instruction");
    expect(html).toContain("1.50 / 2");
    expect(html).toContain("50 of 100 tasks labelled (50.0%)");
    expect(html).toContain("Task types");
    expect(html).toContain("Bug fix");
    expect(html).toContain("Handoff intents");
    expect(html).toContain("Redirect or fix");
    expect(html).toContain("Prompt specificity");
    expect(html).toContain("2 / 2");
    expect(html).toContain("Rework severity");
    expect(html).toContain("1 / 2");
    expect(html).toContain("Inspect fric…5678");
    expect(html).not.toContain(">blind_unverified_edit<");
    expect(html).not.toContain(">corrected_frustrated<");
    expect(html).not.toContain(">environment_or_tooling<");
    expect(html).not.toContain(">ignored_instruction<");
    expect(html).not.toContain(">redirect_fix<");
    expect(html).not.toContain(">handoff_intent<");
    expectNoLegacyLabels(html);
  });

  test("flags low label coverage in Friction HeadContext when under 20%", () => {
    const html = renderView("friction", {
      kpi: [{ harness: "", tasks: 1353, corrected_next_den: 184 }],
    });
    expect(html).toContain(
      "184 of 1,353 tasks labelled (13.6%) · correction denominator (low label coverage)",
    );
  });
});

describe("Cost view", () => {
  test("renders verdict, 5-KPI strip, bucket/class/tier breakdowns, and tail sessions with server token thresholds", () => {
    const html = renderView("cost", {
      verdict: [
        {
          tone: "flat",
          window_mode: "calendar",
          headline: "Errored token share steady at 8.8% over 14 active days.",
          rate_ratio: 1.02,
          tasks: 100,
          recent_tasks: 48,
          active_days: 12,
        },
      ],
      kpi: [
        {
          tasks: 100,
          active_days: 12,
          input_tokens: 12_000_000,
          output_tokens: 2_250_000,
          total_tokens: 14_250_000,
          subagent_tokens: 4_275_000,
          root_tokens: 9_975_000,
          subagent_token_share: 30.0,
          errored_tokens: 1_250_000,
          errored_token_share: 8.8,
          structural_clean_tasks: 75,
          clean_interactive_tasks: 75,
          tokens_per_clean_task: 190_000,
          verified_tasks: 40,
          verified_edit_tokens: 9_400_000,
          tokens_per_verified_edit: 235_000,
          sidecar_judge_calls: 18,
        },
      ],
      tail_summary: [
        {
          sessions: 25,
          total_tokens: 14_250_000,
          tail_sessions: 2,
          tail_tokens: 11_000_000,
          tail_token_share_rate: 77.2,
          tokens_ge_threshold_sessions: 1,
          duration_ge_threshold_sessions: 2,
          token_threshold: 5_000_000,
          duration_threshold_seconds: 1800,
          covered_start: "2026-09-08 12:00:00.000",
          tail_unavailable: 0,
          tail_partial: 0,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 10,
          total_tokens: 2_500_000,
          subagent_tokens: 500_000,
          root_tokens: 2_000_000,
          errored_tokens: 300_000,
          subagent_token_share: 20.0,
          errored_token_share: 12.0,
          tokens_per_task: 250_000,
        },
      ],
      by_bucket: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 80,
          structural_clean_tasks: 75,
          active_days: 10,
          total_tokens: 12_000_000,
          subagent_tokens: 4_000_000,
          errored_tokens: 1_000_000,
          subagent_token_share: 33.3,
          tokens_per_clean_task: 185_000,
          share_of_total_rate: 84.2,
          total_rows: 1,
        },
      ],
      by_class: [
        {
          bucket_class: "code_repo",
          buckets: 2,
          tasks: 100,
          total_tokens: 14_250_000,
          subagent_tokens: 4_275_000,
          errored_tokens: 1_250_000,
          subagent_token_share: 30.0,
          share_of_total_rate: 100.0,
        },
      ],
      by_tier_ttl: [
        {
          service_tier: "priority",
          tasks: 65,
          total_tokens: 9_800_000,
          share_of_total_rate: 68.8,
          input_tokens: 8_200_000,
          output_tokens: 1_600_000,
          cache_hit_rate: 86.5,
          cache_creation_5m_tokens: 320000,
          cache_creation_1h_tokens: 180000,
        },
      ],
      tail_sessions: [
        {
          harness: "claude-code",
          session_id: "tail-abcdef12",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          model: "claude-opus-4",
          tasks: 12,
          duration_seconds: 4200,
          total_tokens: 6_420_000,
          input_tokens: 5_420_000,
          output_tokens: 1_000_000,
          cache_hit_rate: 81.2,
          is_token_tail: 1,
          is_duration_tail: 1,
          started: "2026-09-26T14:00:00Z",
          total_rows: 1,
        },
      ],
    });
    expect(html).toContain("verdict-banner verdict-flat");
    expect(html).toContain('data-columns="5"');
    expect(html).toContain("grid-strip");
    expect(html).toContain("14.3M");
    expect(html).toContain("30.0%");
    expect(html).toContain("8.8%");
    expect(html).toContain("190K");
    expect(html).toContain("235K");
    expect(html).toContain("Token spend by service tier");
    expect(html).toContain("Tokens (0..20M)");
    expect(html).toContain("Tokens (0..10M)");
    expect(html).toContain("Priority");
    expect(html).toContain("Long-tail sessions");
    expect(html).toContain("At least 5M tokens or 30 min duration");
    expect(html).toContain("2 of 25 sessions");
    expect(html).toContain("77.2% of selected tokens");
    expect(html).toContain("6.4M");
    expect(html).toContain("1.2 h");
    expect(html).toContain("Inspect tail…ef12");
    expect(html).toContain("Code repository");
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain(">priority<");
    expectNoLegacyLabels(html);
  });

  test("discloses tail coverage and server threshold copy when range precedes or crosses the snapshot horizon", () => {
    const render = (tail: Row) =>
      renderView("cost", { tail_summary: [tail], tail_sessions: [] });
    const unavailable = render({
      sessions: 0,
      tail_sessions: 0,
      token_threshold: 5_000_000,
      duration_threshold_seconds: 1800,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 1,
      tail_partial: 0,
    });
    expect(unavailable).toContain(
      "Tail sessions unavailable: selected range ends before the snapshot horizon.",
    );
    expect(unavailable).toContain("At least 5M tokens or 30 min duration");
    expect(unavailable).not.toContain("No long-tail sessions");

    const partial = render({
      sessions: 3,
      tail_sessions: 0,
      token_threshold: 2_500_000,
      duration_threshold_seconds: 1800,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 0,
      tail_partial: 1,
    });
    expect(partial).toContain("At least 2.5M tokens or 30 min duration");
    expect(partial).toContain("covers 2026-09-08 onward only");
    expect(partial).toContain(
      "No long-tail sessions (at least 2.5m tokens or 30 min duration) in the selected range.",
    );
  });

  test("surfaces tail_summary failure on the tail panel without fabricating zero sessions", () => {
    const ctx: ViewContextValue = {
      ...viewContext,
      errors: { tail_summary: "Code: 241. DB::Exception: Memory limit" },
    };
    const html = renderView(
      "cost",
      {
        kpi: [
          {
            tasks: 10,
            active_days: 2,
            total_tokens: 1_500_000,
            tokens_per_task: 150_000,
          },
        ],
        tail_summary: [],
        tail_sessions: [],
      },
      ctx,
    );
    expect(html).toContain("1.5M");
    expect(html).toContain("Long-tail sessions");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Query failed. Try a shorter range or retry.");
    expect(html).toContain("Code: 241. DB::Exception: Memory limit");
    expect(html).not.toContain("0 distinct sessions");
    expect(html).not.toContain("No tail sessions");
  });
});

describe("Glossary view", () => {
  test("renders Facts v2 core concepts, view-grouped signal definitions, and exclusions without legacy terms", () => {
    const html = renderToStaticMarkup(<Glossary registry={registry} />);
    for (const term of [
      "Core concepts",
      "Core Facts concepts",
      "Longitudinal trend states",
      "Project bucket",
      "Bucket class",
      "Verification depth",
      "Behavioral regime",
      "Outcome state",
      "Structural clean",
      "Friction target",
      "Proactive gap",
      "Jev decisions",
      "Sidecar judges",
    ]) {
      expect(html).toContain(term);
    }
    expect(html).toContain("Outcome-free provenance");
    expect(html).toContain("choice, binary, and score primitives");
    expect(html).toContain("Tool failure rate");
    expect(html).toContain("Aligned: 1");
    expect(html).toContain("Select lineage");
    expect(html).toContain("System scope");
    expect(html).toContain("Excluded signals");
    expect(html).toContain("Unemitted example signal");
    expectNoLegacyLabels(html);
  });
});

describe("Two-level navigation and filter bar", () => {
  test("StageNav renders 3 stages with active stage and ViewNav scopes sidebar to all 7 themes", () => {
    const loc = readLocation("/cost", "");
    const stageHtml = renderToStaticMarkup(
      <StageNav
        location={loc}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(stageHtml).toContain("Overview");
    expect(stageHtml).toContain("Themes");
    expect(stageHtml).not.toContain("Actions");
    expect(stageHtml).toContain("Health");
    expect(stageHtml.match(/aria-current="page"/g)).toHaveLength(1);
    expect(stageHtml).toContain('class="stage-tab active"');

    const overviewNavHtml = renderToStaticMarkup(
      <ViewNav
        location={readLocation("/overview", "")}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(overviewNavHtml).toContain("Overview");
    expect(overviewNavHtml).toContain("Glossary");
    expect(overviewNavHtml.match(/aria-current="page"/g)).toHaveLength(1);

    const healthNavHtml = renderToStaticMarkup(
      <ViewNav
        location={readLocation("/pipeline", "")}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(healthNavHtml).toContain("Health");
    expect(healthNavHtml).toContain("Overview");
    expect(healthNavHtml).toContain("Coverage grid");
    expect(healthNavHtml).not.toContain("Glossary");
    expect(healthNavHtml.match(/aria-current="page"/g)).toHaveLength(1);

    const navHtml = renderToStaticMarkup(
      <ViewNav
        location={loc}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    for (const title of [
      "Verification",
      "Instruction",
      "Tools",
      "Models",
      "Context",
      "Friction",
      "Cost",
    ]) {
      expect(navHtml).toContain(title);
    }
    expect(navHtml).not.toContain("Glossary");
    expect(navHtml.match(/aria-current="page"/g)).toHaveLength(1);
  });

  test("FilterBar preserves 180d/all on analytical views and clamps only pipeline to 90d", () => {
    const facets: FacetsResponse = {
      queriedAt: "",
      buckets: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 50,
          active_days: 10,
          total_tokens: 2_500_000,
        },
        {
          project_bucket: "(unattributed)",
          bucket_class: "unattributed",
          tasks: 12,
          active_days: 3,
          total_tokens: 400_000,
        },
      ],
      bucket_classes: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          tasks: 50,
          total_tokens: 2_500_000,
        },
        {
          bucket_class: "unattributed",
          buckets: 1,
          tasks: 12,
          total_tokens: 400_000,
        },
      ],
    };
    const renderBar = (viewId: ViewId, filters: Filters = baseFilters) =>
      renderToStaticMarkup(
        <FilterBar
          viewId={viewId}
          filters={filters}
          harnesses={["claude-code", "oh-my-pi"]}
          facets={facets}
          custom={false}
          setCustom={() => {}}
          setRange={() => {}}
          change={() => {}}
        />,
      );

    for (const analyticalView of [
      "overview",
      "verification",
      "tools",
      "cost",
    ] as const) {
      const html = renderBar(analyticalView);
      expect(html).toContain('data-zone="filters"');
      expect(html).toContain('id="window-mode"');
      expect(html).toContain('id="bucket-class"');
      expect(html).toContain('id="include-unattributed"');
      expect(html).toContain('id="project-bucket"');
      expect(html).toContain("Last 14 days");
      expect(html).toContain("Last 180 days");
      expect(html).toContain("All time");
      expect(html).toContain('<optgroup label="Activity categories">');
      expect(html).toContain('<optgroup label="Specific classes">');
      expect(html).toContain("Code generation (50)");
      expect(html).toContain("Prose generation (0)");
      expect(html).toContain("Sandbox &amp; automation (0)");
      expect(html).toContain("All categories (50)");
      expect(html).toContain("Code repository (50)");
      expect(html).not.toContain('value="all_attributed"');
      expect(html).not.toContain('value="unattributed"');
      expect(html.indexOf('value="code_generation"')).toBeLessThan(
        html.indexOf('value="all"'),
      );
      expect(html.indexOf('value="all"')).toBeLessThan(
        html.indexOf('value="code_repo"'),
      );
      expect(html).toContain("agent-introspection");
      expect(html).not.toContain("(unattributed)");
    }

    const withUnattributedHtml = renderBar("overview", {
      ...baseFilters,
      include_unattributed: true,
    });
    expect(withUnattributedHtml).toContain("(unattributed)");

    const pipelineHtml = renderBar("pipeline", {
      ...baseFilters,
      project_bucket: "agent-introspection",
    });
    expect(pipelineHtml).toContain("Last 90 days");
    expect(pipelineHtml).not.toContain("Last 180 days");
    expect(pipelineHtml).not.toContain("All time");
    expect(pipelineHtml).not.toContain('id="bucket-class"');
    expect(pipelineHtml).not.toContain('id="include-unattributed"');
    expect(pipelineHtml).not.toContain('id="project-bucket"');
    expect(pipelineHtml).toContain('data-scope="unbucketed"');

    const longFilters = { ...baseFilters, ...lastDays(180), range: 180 };
    const stageLongHtml = renderToStaticMarkup(
      <StageNav
        location={readLocation("/overview", "?range=180")}
        filters={longFilters}
        viewHref={(id, next) => `/${id}?${filterQuery(next ?? longFilters)}`}
        navigate={() => {}}
      />,
    );
    expect(stageLongHtml).toContain('href="/overview?range=180"');
    expect(stageLongHtml).toContain('href="/verification?range=180"');
    expect(stageLongHtml).toContain('href="/pipeline?range=90"');
    expect(stageLongHtml).not.toContain("/interventions");
  });
});

describe("Snapshot coverage disclosure", () => {
  const unavailableCoverage: SnapshotCoverage = {
    source: "task_diagnostics_snapshot",
    horizonDays: 90,
    horizonStart: "2026-09-08T12:00:00.000Z",
    coveredStart: "2026-08-31T00:00:00.000Z",
    state: "unavailable",
    reason: "verification",
    scope: "datasets",
    datasets: ["kpi", "verify_depth", "vcs_diff", "abandoned_tasks", "daily"],
  };

  test("CoverageNotice explains unavailable and partial snapshot ranges while RangeNotice stays quiet when unavailable", () => {
    const baseResponse: ViewResponse = {
      view: "verification",
      filters: baseFilters,
      queriedAt: "2026-12-07T12:00:00.000Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 2, sqlMs: 7 },
      asOf: null,
      data: { kpi: [], policy_denials: [] },
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
      coverage: unavailableCoverage,
    };
    const unavailableHtml = renderToStaticMarkup(
      <>
        <CoverageNotice response={baseResponse} />
        <RangeNotice response={baseResponse} />
      </>,
    );
    expect(unavailableHtml).toContain("90-day task_diagnostics_snapshot");
    expect(unavailableHtml).toContain("2026-09-08");
    expect(unavailableHtml).not.toContain(
      "No data for this view in the selected range or harness.",
    );

    const partialHtml = renderToStaticMarkup(
      <CoverageNotice
        response={{
          ...baseResponse,
          view: "context",
          coverage: {
            ...unavailableCoverage,
            state: "partial",
            reason: "bucket_filter",
            scope: "view",
            coveredStart: unavailableCoverage.horizonStart,
          },
        }}
      />,
    );
    expect(partialHtml).toContain("covers 2026-09-08 onward only");
    expect(partialHtml).toContain("Clear the project or class filter");
  });

  test("Verification panels show unavailable horizon notice instead of silent zeros while keeping policy_denials", () => {
    const html = renderView(
      "verification",
      {
        kpi: [],
        verify_depth: [],
        vcs_diff: [],
        abandoned_tasks: [],
        daily: [],
        policy_denials: [
          {
            harness: "oh-my-pi",
            tool: "bash",
            project_bucket: "agent-introspection",
            bucket_class: "code_repo",
            denied: 4,
            tasks: 2,
            last_seen: "2026-08-20T10:00:00Z",
            total_rows: 1,
          },
        ],
      },
      { ...viewContext, coverage: unavailableCoverage },
    );
    expect(html).toContain("Unavailable beyond 90 days");
    expect(html).toContain("2026-09-08");
    expect(html).not.toContain("0 of 0 source-editing tasks");
    expect(html).toContain("bash");
  });

  test("Coverage grid auto-expands view groups with unexplained cells and leaves healthy groups collapsed", () => {
    const CoverageView = VIEWS.find((v) => v.id === "pipeline")!.details![0]!
      .component;
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <CoverageView
          data={{
            coverage_summary: [{ cells: 2, unexplained: 1 }],
            coverage: [
              {
                signal: "tools.failure_rate",
                title: "Tool failure rate",
                view: "tools",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.tool_calls",
                own: 0,
                foreign: 0,
                unexplained: 1,
                state: "possible break",
              },
              {
                signal: "pipeline.jev_decisions",
                title: "Jev decisions",
                view: "pipeline",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.jev",
                own: 10,
                foreign: 0,
                unexplained: 0,
                state: "healthy",
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toMatch(
      /<details class="l2-fold" open="" data-q="Q28"><summary><span>Tools<\/span>/,
    );
    expect(html).toMatch(
      /<details class="l2-fold" data-q="Q28"><summary><span>Pipeline<\/span>/,
    );
  });

  test("FilterBar hides Window mode on pipeline and displays facetsError on analytical views", () => {
    const facets: FacetsResponse = {
      queriedAt: "",
      buckets: [],
      bucket_classes: [],
    };
    const pipeHtml = renderToStaticMarkup(
      <FilterBar
        viewId="pipeline"
        filters={baseFilters}
        harnesses={["claude-code"]}
        facets={facets}
        facetsError="Project options could not be refreshed"
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(pipeHtml).not.toContain('id="window-mode"');
    expect(pipeHtml).not.toContain("data-facets-error");

    const overviewHtml = renderToStaticMarkup(
      <FilterBar
        viewId="overview"
        filters={baseFilters}
        harnesses={["claude-code"]}
        facets={facets}
        facetsError="Project options could not be refreshed"
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(overviewHtml).toContain('id="window-mode"');
    expect(overviewHtml).toContain("Project options could not be refreshed");
  });

  test("CoverageNotice omits filter-clearing advice when canRestoreByClearingFilters is false", () => {
    const html = renderToStaticMarkup(
      <CoverageNotice
        response={{
          view: "tools",
          filters: baseFilters,
          queriedAt: "2026-12-07T12:00:00.000Z",
          elapsedMs: 10,
          timings: { registryMs: 1, routeCountsMs: 2, sqlMs: 7 },
          asOf: null,
          data: {},
          errors: {},
          thresholds: { minRateN: 20 },
          contributions: {},
          coverage: {
            ...unavailableCoverage,
            reason: "bucket_filter",
            canRestoreByClearingFilters: false,
          },
        }}
      />,
    );
    expect(html).toContain("90-day task_diagnostics_snapshot");
    expect(html).not.toContain("Clear the project or class filter");
  });

  test("Round-1 view fidelity: active-days labels, Context unmeasured cache writes, Friction steer N/A and v2 targets, Cost >90d tail qualifier, and Glossary categories", () => {
    const activeCtx: ViewContextValue = {
      ...viewContext,
      filters: { ...baseFilters, window_mode: "active" },
    };
    const overviewActive = renderView(
      "overview",
      {
        verdict: [
          {
            tone: "flat",
            window_mode: "active",
            comparator_unit: "active_days",
            headline: "Steady.",
            tasks: 120,
            recent_tasks: 40,
            active_days: 28,
          },
        ],
        theme_health: [],
      },
      activeCtx,
    );
    expect(overviewActive).toContain("14 active days vs. prior 42 active days");
    expect(overviewActive).toContain("Bar fill: recent 14 active-day rate");
    expect(overviewActive).not.toContain("Bar fill: recent 14d rate");

    const contextUnmeasured = renderView("context", {
      kpi: [
        {
          harness: "",
          tasks: 40,
          input_tokens: 500_000,
          cached_input: 300_000,
          uncached_input: 200_000,
          cache_hit_rate: 60,
          cache_creation_input: 0,
          cache_write_observed_tasks: 0,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 10,
          input_tokens: 100_000,
          cached_input: 60_000,
          uncached_input: 40_000,
          cache_creation_input: 0,
          cache_write_observed_tasks: 0,
        },
      ],
    });
    expect(contextUnmeasured).toContain("Unmeasured");
    expect(contextUnmeasured).toContain(
      "Uncached input (write split unmeasured)",
    );

    const antigravityRegistry = {
      ...registry,
      harnesses: [
        { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
      ],
      support: [
        {
          signal: "friction.interrupt",
          harness: "antigravity-cli",
          harness_label: "Antigravity CLI",
          route: "agy.interrupt",
          alignment: "aligned",
          note: "",
        },
        {
          signal: "friction.steer",
          harness: "antigravity-cli",
          harness_label: "Antigravity CLI",
          route: "",
          alignment: "not applicable",
          note: "Antigravity CLI does not emit mid-task steers.",
        },
      ],
    } as unknown as Registry;
    const frictionAgy = renderView(
      "friction",
      {
        kpi: [
          {
            harness: "",
            tasks: 50,
            interrupted_tasks: 2,
            interrupted_rate: 4.0,
            interrupt_observed_tasks: 50,
            steered_tasks: 0,
            steered_rate: 0.0,
            steer_observed_tasks: 0,
            corrected_next_den: 20,
            v2_followup_labelled_tasks: 12,
          },
        ],
        friction_targets: [
          {
            friction_target: "assistant",
            tasks: 12,
            share_rate: 100,
            corrected_n: 4,
            frustrated_n: 1,
          },
        ],
      },
      {
        ...viewContext,
        registry: antigravityRegistry,
        filters: { ...baseFilters, harness: "antigravity-cli" },
      },
    );
    expect(frictionAgy).toContain("Not applicable");
    expect(frictionAgy).toContain(
      "Antigravity CLI does not emit mid-task steers.",
    );
    expect(frictionAgy).toContain("v2 target-attributed follow-ups");
    expect(frictionAgy).toContain("12 of 20 labelled follow-ups");

    const costLong = renderView(
      "cost",
      {
        tail_summary: [
          {
            sessions: 10,
            tail_sessions: 2,
            tail_token_share_rate: 42.5,
            token_threshold: 5_000_000,
            duration_threshold_seconds: 1800,
            covered_start: "2026-09-08 00:00:00",
            tail_unavailable: 0,
            tail_partial: 1,
          },
        ],
      },
      {
        ...viewContext,
        filters: { ...baseFilters, ...lastDays(180), range: 180 },
      },
    );
    expect(costLong).toContain("42.5% of snapshot-covered tokens (last 90d)");
    expect(costLong).not.toContain("42.5% of selected tokens");

    const glossaryHtml = renderToStaticMarkup(<Glossary registry={registry} />);
    expect(glossaryHtml).toContain("Code generation (default)");
    expect(glossaryHtml).toContain("Prose generation");
    expect(glossaryHtml).toContain("Sandbox &amp; automation");
    expect(glossaryHtml).toContain("Unattributed → Included");
    expect(glossaryHtml).not.toContain("Code repository (default filter)");
  });

  test("Coverage grid keeps state=unexplained in affected-harness links and shows Unavailable banner on route_counts error", () => {
    const CoverageView = VIEWS.find((v) => v.id === "pipeline")!.details![0]!
      .component;
    const htmlWithUnexplained = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          viewHref: (id, next) => `/${id}?${filterQuery(next ?? baseFilters)}`,
        }}
      >
        <CoverageView
          data={{
            coverage_summary: [{ cells: 1, unexplained: 1 }],
            coverage: [
              {
                signal: "tools.failure_rate",
                title: "Tool failure rate",
                view: "tools",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.tool_calls",
                own: 0,
                foreign: 0,
                unexplained: 1,
                state: "possible break",
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(htmlWithUnexplained).toContain("state=unexplained");

    const htmlUnavailable = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          errors: { route_counts: "ClickHouse unavailable" },
        }}
      >
        <CoverageView data={{ coverage_summary: [], coverage: [] }} />
      </ViewContext.Provider>,
    );
    expect(htmlUnavailable).toContain("verdict-insufficient");
    expect(htmlUnavailable).toContain("Unavailable");
    expect(htmlUnavailable).not.toContain("verdict-improving");
    expect(htmlUnavailable).not.toContain("Zero unexplained coverage cells");
  });
});
