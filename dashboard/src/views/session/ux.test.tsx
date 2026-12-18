import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type {
  Filters,
  Registry,
  SessionResponse,
  ViewId,
} from "../../contracts";
import { Session, SessionMissingState, type SessionTab } from ".";
import {
  buildModelUsageRows,
  buildSessionPageUrl,
  buildTokenKindSlices,
  cleanOptionalText,
  computeSessionSummary,
  formatTrajectoryAvg,
  formatTrajectoryMetric,
  humanHarnessName,
  niceCeiling,
  niceDurationCeiling,
  parseFromView,
  readInitialCallOutcome,
  readInitialFromView,
  splitTargetsList,
} from "./model";
import { syncTrajectoryWindow } from "./trajectory-window";

const FILTERS: Filters = {
  start: "2026-11-25T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const REGISTRY: Registry = {
  signals: [],
  routes: [],
  support: [],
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

const renderSession = (
  response: SessionResponse,
  opts?: {
    initialTab?: SessionTab;
    initialExpandedTurn?: number;
    initialOutcome?: string;
    initialFrom?: ViewId;
  },
) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={CTX}>
      <Session
        response={response}
        initialTab={opts?.initialTab}
        initialExpandedTurn={opts?.initialExpandedTurn}
        initialOutcome={opts?.initialOutcome}
        initialFrom={opts?.initialFrom}
      />
    </ViewContext.Provider>,
  );

const RICH_SESSION: SessionResponse = {
  harness: "claude-code",
  session: "5387d75a-2e18-4be8-bbe8-42b27b18b756",
  queriedAt: "2026-12-10T01:44:03Z",
  source: "snapshot",
  diagnosticsHorizonDays: 90,
  data: {
    head_counts: [{ tasks: 2, calls: 30, failed: 2, signals: 3 }],
    tasks: [
      {
        task_id: "17fe50f1d04c0da8",
        started: "2026-11-29 22:27:29.120",
        duration_seconds: 120,
        project_bucket: "skills",
        bucket_class: "config_tooling",
        model: "claude-opus-5-5",
        effort: "medium",
        service_tier: "standard",
        model_steps: 24,
        input_tokens: 20_000_000,
        output_tokens: 200_000,
        total_tokens: 20_200_000,
        reasoning_tokens: 50_000,
        tool_calls: 26,
        failed_tool_calls: 1,
        edit_calls: 0,
        verify_calls: 0,
        verify_depth: "V_NONE",
        verified_after_last_edit: 0,
        abandoned_red_verify: 0,
        behavioral_regime: "env_tool_friction",
        outcome_state: "accepted",
        is_structural_clean: 1,
        is_clean_interactive: 1,
        interrupted: 0,
        steered: 0,
        errored: 0,
        ended_on_failed_tool: 0,
        task_type: "bugfix",
        friction_target_next: "",
        correction_kind: "",
        handoff_intent_next: "",
      },
      {
        task_id: "99aa50f1d04c1111",
        started: "2026-11-30 10:30:00.000",
        duration_seconds: 240,
        project_bucket: "skills",
        bucket_class: "config_tooling",
        model: "claude-opus-5-5",
        effort: "medium",
        service_tier: "standard",
        model_steps: 14,
        input_tokens: 10_000_000,
        output_tokens: 100_000,
        total_tokens: 10_100_000,
        reasoning_tokens: 0,
        tool_calls: 4,
        failed_tool_calls: 1,
        edit_calls: 2,
        verify_calls: 1,
        verify_depth: "V_GREEN_UNIT",
        verified_after_last_edit: 1,
        abandoned_red_verify: 0,
        behavioral_regime: "verified_clean_edit",
        outcome_state: "corrected",
        is_structural_clean: 1,
        is_clean_interactive: 1,
        interrupted: 0,
        steered: 0,
        errored: 0,
        ended_on_failed_tool: 0,
        task_type: "feature",
        friction_target_next: "assistant",
        correction_kind: "ignored_instruction",
        handoff_intent_next: "redirect_fix",
        proactive_gap_next: 0.42,
        rework_severity_next: 2,
      },
    ],
    usage: [
      {
        model: "claude-opus-5-5",
        effort: "medium",
        operations: 40,
        input: 29_500_000,
        cached: 28_000_000,
        output: 280_000,
        reasoning: 50_000,
      },
      {
        model: "claude-haiku-5-5",
        effort: "low",
        operations: 5,
        input: 500_000,
        cached: 0,
        output: 20_000,
        reasoning: null,
      },
    ],
    model_calls: [
      {
        outcome: "succeeded",
        error_class: "",
        n: 44,
        ttft_p50: 0.8,
        p50: 3.7,
      },
      {
        outcome: "failed",
        error_class: "rate_limit",
        n: 1,
        ttft_p50: null,
        p50: 1.2,
      },
    ],
    call_outcomes: [
      { outcome: "failed", n: 2 },
      { outcome: "succeeded", n: 28 },
    ],
    calls: [
      {
        at: "2026-11-29 22:29:37.000",
        task_id: "17fe50f1d04c0da8",
        tool: "Bash",
        action_kind: "explore_read",
        outcome: "failed",
        error_category: "path_not_found",
        command: "ls",
        exit_code: 1,
        duration_ms: 49,
        failure_signature: "ls: AGENTS.md: No such file or directory",
        targets: "CLAUDE.md, AGENTS.md, README.md",
      },
    ],
    signal_types: [{ signal: "tool_decision", n: 3 }],
    signals: [
      {
        at: "2026-11-29 22:27:32.000",
        turn_id: "17fe50f1d04c0da8",
        signal: "tool_decision",
        detail: "accept",
        source: "config",
        tool: "Bash",
      },
    ],
  },
};

describe("Session UX helpers", () => {
  test("reconciles summary counts, token slices, and model cohorts to 100%", () => {
    const summary = computeSessionSummary(RICH_SESSION);
    expect(summary.taskTotal).toBe(2);
    expect(summary.callTotal).toBe(30);
    expect(summary.failedCalls).toBe(2);
    expect(summary.usageTotal).toBe(30_300_000);
    expect(summary.cacheHitRate).toBeCloseTo((28 / 30) * 100, 3);
    expect(summary.editedTurns).toBe(1);
    expect(summary.verifiedEdits).toBe(1);
    expect(summary.assistantFrictionTurns).toBe(1);

    const kindSlices = buildTokenKindSlices(summary);
    const kindSum = kindSlices.reduce((s, x) => s + x.tokens, 0);
    expect(kindSum).toBe(summary.usageTotal);
    expect(kindSlices.every((s) => !s.basisNote.startsWith("of "))).toBe(true);

    const modelRows = buildModelUsageRows(RICH_SESSION.data["usage"]!);
    expect(modelRows).toHaveLength(2);
    expect(modelRows[0]!.sharePct + modelRows[1]!.sharePct).toBeCloseTo(100, 5);
  });

  test("distinguishes unverified edits, test-only turns, and cancelled model calls", () => {
    const unverified: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        tasks: [
          {
            ...RICH_SESSION.data["tasks"]![1],
            edited_source_code: 1,
            edit_calls: 2,
            verify_depth: "V_NONE",
            verified_after_last_edit: 0,
            abandoned_red_verify: 0,
            friction_target_next: "",
          },
        ],
        model_calls: [
          {
            outcome: "cancelled",
            error_class: "",
            n: 3,
            ttft_p50: null,
            p50: null,
          },
        ],
        head_counts: [{ tasks: 1, calls: 4, failed: 0, signals: 0 }],
      },
    };
    const unverifiedSummary = computeSessionSummary(unverified);
    expect(unverifiedSummary.editedTurns).toBe(1);
    expect(unverifiedSummary.verifiedEdits).toBe(0);
    expect(unverifiedSummary.modelCallsFailed).toBe(0);
    expect(unverifiedSummary.modelCallsCancelled).toBe(3);

    const unverifiedHtml = renderSession(unverified);
    expect(unverifiedHtml).toContain("Unverified");
    expect(unverifiedHtml).not.toContain(">Verified<");
    expect(unverifiedHtml).toContain(">Clean<");
    expect(unverifiedHtml).not.toContain(">Watch<");
    expect(unverifiedHtml).toContain("3 (3 cancelled)");

    const testOnly: SessionResponse = {
      ...unverified,
      data: {
        ...unverified.data,
        tasks: [
          {
            ...RICH_SESSION.data["tasks"]![0],
            edited_source_code: 0,
            edit_calls: 0,
            verify_calls: 2,
            verify_depth: "V_GREEN_UNIT",
            verified_after_last_edit: 0,
          },
        ],
      },
    };
    const testOnlySummary = computeSessionSummary(testOnly);
    expect(testOnlySummary.editedTurns).toBe(0);
    expect(testOnlySummary.verifiedEdits).toBe(0);
    expect(renderSession(testOnly)).toContain("No edits");
  });

  test("formats helper labels, ceilings, targets, and optional blanks cleanly", () => {
    expect(humanHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(cleanOptionalText("—")).toBe("");
    expect(cleanOptionalText("  ")).toBe("");
    expect(niceCeiling([26, 905], 5)).toBe(1000);
    expect(niceDurationCeiling([4400])).toBe(5400);
    expect(formatTrajectoryMetric(0, "duration")).toBe("0 s");
    expect(formatTrajectoryMetric(2700, "duration")).toBe("45 min");
    expect(formatTrajectoryMetric(5400, "duration")).toBe("1.5 h");
    expect(formatTrajectoryAvg(57, "calls")).toBe("Avg 57 calls");
    expect(splitTargetsList("a.ts, b.ts, c.ts")).toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
  });
});

describe("Session view Lab Notebook UX", () => {
  test("Tab 1 renders identity bar, 4-up highlights, toolbar, timeline SVG, and collapsed-by-default turns", () => {
    const html = renderSession(RICH_SESSION);
    expect(html).toContain('data-zone="given"');
    expect(html).toContain('data-zone="head"');
    expect(html).toContain('data-zone="filters"');
    expect(html).toContain('data-zone="board"');
    expect(html).toContain("5387…b756");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Config and tooling");
    expect(html).toContain("High cache");
    expect(html).toContain('class="highlight-tag ses-status-tag"');
    expect(html).toContain("highlight-dot highlight-dot-ok ses-dot-ok");
    expect(html).not.toContain("ses-status-chip");
    expect(html).toContain('class="theme-icon-badge" data-theme="models"');
    expect(html).toContain('class="theme-icon-badge" data-theme="context"');
    expect(html).toContain('class="theme-icon-badge" data-theme="tools"');
    expect(html).toContain(
      'class="theme-icon-badge" data-theme="verification"',
    );
    expect(html).toContain("Cache hit (input) ↑");
    expect(html).toContain("Median model call ↓");
    expect(html).toContain("Turn trajectory timeline");
    expect(html).toContain("Tokens per turn (input + output)");
    expect(html).toContain("Turn diagnostics");
    expect(html).not.toContain('class="ses-drawer"');
    expect(html).not.toContain("Steady");
    expect(html).not.toContain("View as table");
  });

  test("Expanded Turn 1 drawer puts actions at top, avoids duplicating Started, and marks 0-edit verification N/A", () => {
    const html = renderSession(RICH_SESSION, { initialExpandedTurn: 0 });
    expect(html).toContain("Scope to Turn 1");
    expect(html).toContain("Inspect tool calls →");
    expect(html).toContain("Task model");
    expect(html).toContain("Not applicable");
    expect(html).toContain("Follow-up friction &amp; handoff");
    expect(html).not.toContain("(Jev)");
  });

  test("Tab 2 renders linked donut, sortable Share of total & Basis, sortable Model calls, and full-session scope note", () => {
    const html = renderSession(RICH_SESSION, { initialTab: "usage" });
    expect(html).toContain("Full-session totals · not turn-scoped");
    expect(html).toContain("Token composition &amp; model usage");
    expect(html).toContain("By model &amp; effort");
    expect(html).toContain("Model calls by outcome");
    expect(html).toContain("Calls (0–100%)");
    expect(html).toContain("Rate limit");
    expect(html).not.toContain('aria-label="Scope session details by turn"');
  });

  test("Tab 3 & Tab 4 humanize Bash, render single footer count, and include typed cross-links", () => {
    const callsHtml = renderSession(RICH_SESSION, { initialTab: "calls" });
    expect(callsHtml).toContain("Shell bash");
    expect(callsHtml).toContain("Exit code");
    expect(callsHtml).toContain("Showing 1–1 of 30 tool calls");
    expect(callsHtml).toContain("Open Tools →");
    expect(callsHtml.match(/Showing 1–1 of 30 tool calls/g)?.length).toBe(1);

    const signalsHtml = renderSession(RICH_SESSION, { initialTab: "signals" });
    expect(signalsHtml).toContain("Tool decision");
    expect(signalsHtml).toContain("Shell bash");
    expect(signalsHtml).toContain("Showing 1–1 of 3 user signals");
    expect(signalsHtml).toContain("Open Friction →");
    expect(signalsHtml.match(/Showing 1–1 of 3 user signals/g)?.length).toBe(1);

    const emptySignalsSession: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [{ tasks: 2, calls: 30, failed: 2, signals: 0 }],
        signals: [],
        signal_types: [],
      },
    };
    const emptyHtml = renderSession(emptySignalsSession, {
      initialTab: "signals",
    });
    expect(emptyHtml).toContain(
      "0 mid-turn interrupts, steers, or approval events recorded in this session",
    );
    expect(emptyHtml).toContain("Follow-up prompt labels");
    expect(emptyHtml).toContain("Inspect tool calls →");
  });

  test("SessionMissingState renders instructive empty state and unknown-harness notice", () => {
    const registry: Registry = {
      signals: [],
      support: [],
      routes: [],
      strays: [],
      exclusions: [],
      harnesses: [
        { harness: "claude-code", label: "Claude Code", enabled: 1 },
        { harness: "codex-app-server", label: "Codex", enabled: 1 },
      ],
      hidden: [],
    };
    const renderMissing = (harness: string, session: string) =>
      renderToStaticMarkup(
        <ViewContext.Provider
          value={{
            registry,
            minRateN: 20,
            contributions: {},
            filters: {
              start: "2026-12-01T00:00:00.000Z",
              end: "2026-12-10T00:00:00.000Z",
              harness: "",
            },
            sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
            viewHref: (v) => `/${v}`,
            navigate: () => undefined,
            errors: {},
          }}
        >
          <SessionMissingState
            harness={harness}
            session={session}
            registry={registry}
          />
        </ViewContext.Provider>,
      );

    const emptyParams = renderMissing("", "");
    expect(emptyParams).toContain("No session selected");
    expect(emptyParams).toContain("Return to Overview");
    expect(emptyParams).not.toContain("Query failed");

    const unknownHarness = renderMissing("unknown-harness", "abc");
    expect(unknownHarness).toContain("Unknown harness");
    expect(unknownHarness).toContain("unknown-harness");
    expect(unknownHarness).toContain("Claude Code");
    expect(unknownHarness).not.toContain("Query failed");
  });

  test("Follow-up prompt labels apply >= 0.5 threshold to proactive_gap_next and render unavailable for missing scores", () => {
    const thresholdSession: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        tasks: [
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            task_id: "t-below",
            corrected_next: 0,
            friction_target_next: "",
            correction_kind: "",
            handoff_intent_next: "",
            proactive_gap_next: 0.01,
          },
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            task_id: "t-below-corrected",
            corrected_next: 1,
            friction_target_next: "tools",
            correction_kind: "retry",
            handoff_intent_next: "",
            proactive_gap_next: 0.49,
          },
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            task_id: "t-at-threshold",
            corrected_next: 0,
            friction_target_next: "",
            correction_kind: "",
            handoff_intent_next: "",
            proactive_gap_next: 0.5,
          },
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            task_id: "t-above",
            corrected_next: 0,
            friction_target_next: "",
            correction_kind: "",
            handoff_intent_next: "",
            proactive_gap_next: 0.85,
          },
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            task_id: "t-missing",
            corrected_next: 1,
            friction_target_next: "instructions",
            correction_kind: "",
            handoff_intent_next: "",
            proactive_gap_next: null,
          },
        ],
      },
    };
    const html = renderSession(thresholdSession, { initialTab: "signals" });
    // Turn 1 (0.01 alone) should not appear as a proactive gap row.
    expect(html).not.toContain("#1</td>");
    // Turn 2 (0.49 with correction) renders No for proactive gap.
    expect(html).toContain("#2</td>");
    expect(html).toContain("<td>No</td>");
    // Turn 3 (0.5) and Turn 4 (0.85) render Yes.
    expect(html).toContain("#3</td>");
    expect(html).toContain("#4</td>");
    expect(html).toContain("<td>Yes</td>");
    // Turn 5 (null score with correction) renders em-dash (unavailable).
    expect(html).toContain("#5</td>");
    expect(html).toContain("<td>—</td>");
  });

  test("buildSessionPageUrl encodes exposure_tier for server-side safety pagination", () => {
    const url = buildSessionPageUrl("safety", {
      harness: "codex_exec",
      session: "sess-tier-1",
      offset: 0,
      taskId: "",
      afterTs: "2026-12-09 14:00:00",
      beforeTs: "2026-12-09 15:00:00",
      eventFamily: "secret_exposure",
      exposureTier: "test_fixture_warning",
    });
    expect(url).toContain("exposure_tier=test_fixture_warning");
    expect(url).toContain("event_family=secret_exposure");
    expect(url).toContain("offset=0");
  });

  test("parses from/outcome query params, renders origin breadcrumb, and filters Calls tab on initial outcome", () => {
    expect(parseFromView("tools")).toBe("tools");
    expect(parseFromView("/friction")).toBe("friction");
    expect(parseFromView("/pipeline/coverage")).toBe("pipeline");
    expect(parseFromView("https://evil.example/tools")).toBe("overview");
    expect(parseFromView("unknown_view")).toBe("overview");
    expect(readInitialFromView(undefined, "?from=verification&tab=calls")).toBe(
      "verification",
    );
    expect(readInitialFromView(undefined, "")).toBe("overview");
    expect(readInitialCallOutcome(undefined, "?tab=calls&outcome=failed")).toBe(
      "failed",
    );

    const defaultCrumbHtml = renderSession(RICH_SESSION);
    expect(defaultCrumbHtml).toContain('aria-label="Session breadcrumb"');
    expect(defaultCrumbHtml).toContain(
      'href="/overview">Overview</a> / <b>Session</b>',
    );

    const toolsCrumbHtml = renderSession(RICH_SESSION, {
      initialFrom: "tools",
    });
    expect(toolsCrumbHtml).toContain(
      'href="/tools">Tools</a> / <b>Session</b>',
    );

    const mixedCallsSession: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [{ tasks: 2, calls: 2, failed: 1, signals: 0 }],
        calls: [
          {
            at: "2026-11-29 22:29:37.000",
            task_id: "17fe50f1d04c0da8",
            tool: "Bash",
            outcome: "failed",
            error_category: "path_not_found",
            command: "pytest broken_test.py",
            exit_code: 1,
            duration_ms: 49,
          },
          {
            at: "2026-11-29 22:29:40.000",
            task_id: "17fe50f1d04c0da8",
            tool: "Read",
            outcome: "succeeded",
            command: "README.md",
            exit_code: 0,
            duration_ms: 12,
          },
        ],
      },
    };
    const filteredCallsHtml = renderSession(mixedCallsSession, {
      initialTab: "calls",
      initialOutcome: "failed",
      initialFrom: "tools",
    });
    expect(filteredCallsHtml).toContain("pytest broken_test.py");
    expect(filteredCallsHtml).not.toContain("README.md");
    expect(filteredCallsHtml).toContain('value="failed" selected=""');
    expect(filteredCallsHtml).toContain("Showing 1–1 of 1 tool calls");
  });

  test("displays Host metadata in the session identity strip when host_name is present and omits it when absent", () => {
    const withHost: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [
          {
            tasks: 2,
            calls: 30,
            failed: 2,
            signals: 3,
            host_name: "adam-mbp.local",
          },
        ],
      },
    };
    const htmlWithHost = renderSession(withHost);
    expect(htmlWithHost).toContain("<dt>Host</dt><dd>adam-mbp.local</dd>");

    const htmlWithoutHost = renderSession(RICH_SESSION);
    expect(htmlWithoutHost).not.toContain("<dt>Host</dt>");
  });

  test("renders Safety rule_id metadata badge on /session?tab=safety and Safety breadcrumb when from=safety", () => {
    const withSafetyRule: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [
          { tasks: 2, calls: 30, failed: 2, signals: 3, safety_events: 2 },
        ],
        safety: [
          {
            at: "2026-12-09 14:25:00",
            event_family: "tool_refusal",
            exposure_tier: "compromise",
            kind: "policy_blocked",
            surface: "tool_call",
            tool_name: "bash",
            command_head: "git",
            detail: "blocked by policy",
            rule_id: "rails.no_force_push",
          },
          {
            at: "2026-12-09 14:26:00",
            event_family: "secret_exposure",
            exposure_tier: "compromise",
            kind: "prefixed_key",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "curl",
            detail: "prefixed_key",
            rule_id: "",
          },
        ],
      },
    };
    const html = renderSession(withSafetyRule, {
      initialTab: "safety",
      initialFrom: "safety",
    });
    expect(html).toContain('href="/safety">Safety</a> / <b>Session</b>');
    expect(html).toContain("rails.no_force_push");
    expect(html).toContain("safety-rule-badge");
    expect(html).toContain("bash · git");
    expect(html).toContain("exec_command · curl");
    expect(html).toContain("ses-safety-table-wrap");
    expect(html).toContain('title="blocked by policy"');
  });

  test("folds task_diagnostics reasoning_tokens into summary, token slices, and model usage when usage.reasoning is 0 (#193)", () => {
    const claudeSession: SessionResponse = {
      ...RICH_SESSION,
      harness: "claude-code",
      session: "77aa7183-f38b-4fd5-9d67-36abb7a40335",
      data: {
        ...RICH_SESSION.data,
        tasks: [
          {
            ...RICH_SESSION.data["tasks"]![0]!,
            model: "claude-sonnet-4-5",
            effort: "high",
            reasoning_tokens: 52_207,
          },
          {
            ...RICH_SESSION.data["tasks"]![1]!,
            model: "claude-sonnet-4-5",
            effort: "high",
            reasoning_tokens: 32_516,
          },
        ],
        usage: [
          {
            model: "claude-sonnet-4-5",
            effort: "high",
            operations: 12,
            input: 500_000,
            cached: 400_000,
            output: 120_000,
            reasoning: 0,
          },
        ],
      },
    };
    const summary = computeSessionSummary(claudeSession);
    expect(summary.usageReasoning).toBe(84_723);
    expect(summary.usageOutput).toBe(120_000);
    expect(summary.usageTotal).toBe(620_000);

    const slices = buildTokenKindSlices(summary);
    const reasoningSlice = slices.find((s) => s.key === "reasoning");
    expect(reasoningSlice?.tokens).toBe(84_723);
    const totalShare = slices.reduce((sum, s) => sum + s.sharePct, 0);
    expect(totalShare).toBeCloseTo(100, 4);

    const modelRows = buildModelUsageRows(
      claudeSession.data["usage"]!,
      claudeSession.data["tasks"]!,
    );
    expect(modelRows[0]?.reasoning).toBe(84_723);
  });

  test("consumes full-session safety_summary totals on Safety tab header & badge with chronological pagination disclosure (#194)", () => {
    const fullSafetySession: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [
          { tasks: 2, calls: 30, failed: 2, signals: 0, safety_events: 347 },
        ],
        safety_summary: [
          { event_family: "pii_exposure", exposure_tier: "compromise", n: 200 },
          {
            event_family: "secret_exposure",
            exposure_tier: "compromise",
            n: 1,
          },
          {
            event_family: "secret_exposure",
            exposure_tier: "test_fixture_warning",
            n: 3,
          },
          {
            event_family: "sensitive_access",
            exposure_tier: "compromise",
            n: 146,
          },
        ],
        safety: [
          {
            at: "2026-12-09 14:25:00",
            event_family: "pii_exposure",
            exposure_tier: "compromise",
            kind: "email",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "cat",
            detail: "codex.tool_result",
          },
        ],
      },
    };
    const html = renderSession(fullSafetySession, { initialTab: "safety" });
    expect(html).toContain("Safety (347)");
    expect(html).toContain("<span>PII / email</span><strong>200</strong>");
    expect(html).toContain("<span>Secrets</span><strong>1</strong>");
    expect(html).toContain("<span>Sensitive access</span><strong>146</strong>");
    expect(html).toContain("<span>Fixture warnings</span><strong>3</strong>");
    expect(html).toContain("chronological, 100 per page");
    expect(html).toContain('title="codex.tool_result"');
  });

  test("counts test_fixture_warning exclusively under Fixture warnings across all families (#291)", () => {
    const fixtureSession: SessionResponse = {
      ...RICH_SESSION,
      data: {
        ...RICH_SESSION.data,
        head_counts: [
          { tasks: 2, calls: 30, failed: 2, signals: 0, safety_events: 10 },
        ],
        safety_summary: [
          {
            event_family: "secret_exposure",
            exposure_tier: "compromise",
            n: 1,
          },
          {
            event_family: "pii_exposure",
            exposure_tier: "test_fixture_warning",
            n: 2,
          },
          {
            event_family: "tool_refusal",
            exposure_tier: "test_fixture_warning",
            n: 3,
          },
          {
            event_family: "sensitive_access",
            exposure_tier: "test_fixture_warning",
            n: 4,
          },
        ],
        safety: [],
      },
    };
    const html = renderSession(fixtureSession, { initialTab: "safety" });
    expect(html).toContain("<span>Secrets</span><strong>1</strong>");
    expect(html).toContain("<span>Fixture warnings</span><strong>9</strong>");
    expect(html).toContain("<span>PII / email</span><strong>0</strong>");
    expect(html).toContain(
      "<span>Refusals &amp; blocks</span><strong>0</strong>",
    );
    expect(html).toContain("<span>Sensitive access</span><strong>0</strong>");

    const rowFallbackSession: SessionResponse = {
      ...fixtureSession,
      data: {
        ...fixtureSession.data,
        safety_summary: [],
        safety: [
          {
            at: "2026-12-09 14:25:00",
            event_family: "pii_exposure",
            exposure_tier: "test_fixture_warning",
            kind: "email",
          },
          {
            at: "2026-12-09 14:25:01",
            event_family: "sensitive_access",
            exposure_tier: "test_fixture_warning",
            kind: "env_file",
          },
          {
            at: "2026-12-09 14:25:02",
            event_family: "pii_exposure",
            exposure_tier: "compromise",
            kind: "email",
          },
        ],
      },
    };
    const fallbackHtml = renderSession(rowFallbackSession, {
      initialTab: "safety",
    });
    expect(fallbackHtml).toContain(
      "<span>Fixture warnings</span><strong>2</strong>",
    );
    expect(fallbackHtml).toContain(
      "<span>PII / email</span><strong>1</strong>",
    );
    expect(fallbackHtml).toContain(
      "<span>Sensitive access</span><strong>0</strong>",
    );
  });

  test("Follow-up prompt labels table sets explicit Started column width and full UTC title tooltip (#255)", () => {
    const signalsHtml = renderSession(RICH_SESSION, { initialTab: "signals" });
    expect(signalsHtml).toContain("ses-fl-started");
    expect(signalsHtml).toContain("ses-fl-started-cell");
    expect(signalsHtml).toContain('title="2026-11-30 10:30:00 UTC"');
  });

  test("syncTrajectoryWindow keeps explicit paging while selection is unchanged and reveals newly selected turns", () => {
    const paged = syncTrajectoryWindow(
      { start: 80, lastTotal: 160, lastSelected: 4 },
      160,
      4,
    );
    expect(paged.start).toBe(80);

    const jumped = syncTrajectoryWindow(
      { start: 0, lastTotal: 160, lastSelected: 4 },
      160,
      95,
    );
    expect(jumped.start).toBe(80);

    const initialReveal = syncTrajectoryWindow(
      { start: 0, lastTotal: -1, lastSelected: null },
      200,
      170,
    );
    expect(initialReveal.start).toBe(120);

    const shrunk = syncTrajectoryWindow(
      { start: 120, lastTotal: 200, lastSelected: null },
      110,
      null,
    );
    expect(shrunk.start).toBe(30);

    const small = syncTrajectoryWindow(
      { start: 80, lastTotal: 160, lastSelected: 4 },
      40,
      4,
    );
    expect(small.start).toBe(0);
  });
});
