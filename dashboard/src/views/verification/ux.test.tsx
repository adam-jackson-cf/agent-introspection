import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Registry, Row } from "../../contracts";
import Verification from ".";
import { sortAuditRowsForSubTab } from "./guardrails";
import {
  classifySecondaryShift,
  displayedDiffPp,
  hasDailyGap,
  niceRateMax,
  pickHarnessPockets,
  priorDeltaText,
} from "./model";

const fullRegistry: Registry = {
  signals: [
    {
      signal: "guard.policy_blocked",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Policy denials",
      question: "Which tool calls were blocked by policy?",
      unit: "count",
      formula: "countIf(policy_blocked = 1)",
    },
  ],
  support: [
    {
      signal: "guard.policy_blocked",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.tool",
      alignment: "aligned",
      note: "",
    },
    {
      signal: "guard.policy_blocked",
      harness: "codex-app-server",
      harness_label: "Codex app-server",
      route: "codex.tool",
      alignment: "aligned",
      note: "",
    },
  ],
  routes: [],
  strays: [],
  exclusions: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex-app-server", label: "Codex Desktop", enabled: 1 },
    { harness: "oh-my-pi", label: "Oh-My-Pi", enabled: 1 },
  ],
  hidden: [],
};

const policyNotApplicableRegistry: Registry = {
  ...fullRegistry,
  support: [
    {
      signal: "guard.policy_blocked",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "",
      alignment: "not applicable",
      note: "Claude Code does not emit policy-blocked tool outcomes.",
    },
    {
      signal: "guard.policy_blocked",
      harness: "codex-app-server",
      harness_label: "Codex app-server",
      route: "",
      alignment: "not applicable",
      note: "Codex Desktop does not emit policy-blocked tool outcomes.",
    },
  ],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex-app-server", label: "Codex Desktop", enabled: 1 },
  ],
};

function makeCtx(overrides: Partial<ViewContextValue> = {}): ViewContextValue {
  return {
    registry: fullRegistry,
    minRateN: 20,
    contributions: {},
    filters: {
      start: "2026-11-26T00:00:00Z",
      end: "2026-12-11T00:00:00Z",
      harness: "",
      range: 14,
      bucket_class: "code_repo",
    },
    sessionHref: (harness, session) =>
      `/session?harness=${harness}&session=${session}`,
    viewHref: (id, filters) =>
      `/${id}${filters?.harness ? `?harness=${filters.harness}` : ""}`,
    navigate: () => {},
    errors: {},
    ...overrides,
  };
}

const sampleData: Record<string, Row[]> = {
  kpi: [
    {
      harness: "",
      tasks: 1126,
      edited_source_tasks: 390,
      verified_tasks: 281,
      verified_rate: 72.1,
      abandoned_red_verify: 5,
      abandoned_red_rate: 0.4,
      post_edit_vcs_diff: 99,
      vcs_diff_rate: 25.4,
      gate_bypass_tasks: 12,
      gate_bypass_rate: 1.1,
      gate_bypass_calls: 86,
    },
    {
      harness: "claude-code",
      tasks: 500,
      edited_source_tasks: 210,
      verified_tasks: 165,
      verified_rate: 78.6,
      abandoned_red_verify: 1,
      abandoned_red_rate: 0.2,
      post_edit_vcs_diff: 68,
      vcs_diff_rate: 32.4,
      gate_bypass_tasks: 3,
      gate_bypass_rate: 0.6,
    },
    {
      harness: "codex-app-server",
      tasks: 420,
      edited_source_tasks: 150,
      verified_tasks: 96,
      verified_rate: 64.0,
      abandoned_red_verify: 4,
      abandoned_red_rate: 1.0,
      post_edit_vcs_diff: 27,
      vcs_diff_rate: 18.0,
      gate_bypass_tasks: 8,
      gate_bypass_rate: 1.9,
    },
    {
      harness: "oh-my-pi",
      tasks: 10,
      edited_source_tasks: 8,
      verified_tasks: 8,
      verified_rate: 100,
      abandoned_red_verify: 0,
      abandoned_red_rate: 0,
      post_edit_vcs_diff: 4,
      vcs_diff_rate: 50,
      gate_bypass_tasks: 0,
      gate_bypass_rate: 0,
    },
  ],
  trend: [
    {
      trend_state: "persistent_flat",
      recent_rate: 0.4,
      prior_rate: 0.9,
      recent_tasks: 1080,
      active_days: 14,
      recent_verify_rate: 72.1,
      prior_verify_rate: 66.0,
      recent_gate_bypass_rate: 1.1,
      prior_gate_bypass_rate: 1.2,
    },
  ],
  daily: [
    {
      day: "2026-11-26",
      tasks: 80,
      edited_source_tasks: 28,
      verify_rate: 71.4,
      vcs_diff_rate: 25.0,
      abandoned_red_rate: 0.0,
      verify_calls: 140,
      gate_bypasses: 4,
      policy_blocked_calls: 1,
    },
    {
      day: "2026-11-27",
      tasks: 15,
      edited_source_tasks: 10,
      verify_rate: 80.0,
      vcs_diff_rate: 30.0,
      abandoned_red_rate: 1.2,
      verify_calls: 95,
      gate_bypasses: 2,
      policy_blocked_calls: 0,
    },
  ],
  verify_depth: [
    {
      verify_depth: "V_GREEN_UNIT",
      edited_source_tasks: 112,
      share_rate: 28.7,
      corrected_rate: 14.3,
      corrected_n: 3,
      corrected_den: 21,
      abandoned_red_verify: 0,
    },
    {
      verify_depth: "V_GREEN_FULL_GATE",
      edited_source_tasks: 90,
      share_rate: 23.1,
      corrected_rate: 12.5,
      corrected_n: 1,
      corrected_den: 8,
      abandoned_red_verify: 0,
    },
    {
      verify_depth: "V_RED",
      edited_source_tasks: 2,
      share_rate: 0.5,
      corrected_rate: null,
      corrected_n: 0,
      corrected_den: 0,
      abandoned_red_verify: 2,
    },
  ],
  vcs_diff: [
    {
      post_edit_vcs_diff: 1,
      tasks: 99,
      share_rate: 25.4,
      corrected_rate: 16.0,
      corrected_n: 4,
      corrected_den: 25,
      abandoned_red_verify: 0,
    },
    {
      post_edit_vcs_diff: 0,
      tasks: 291,
      share_rate: 74.6,
      corrected_rate: 21.0,
      corrected_n: 10,
      corrected_den: 48,
      abandoned_red_verify: 2,
    },
  ],
  abandoned_tasks: [
    {
      harness: "codex-app-server",
      session_id: "sess-abandoned-1",
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      edit_calls: 4,
      verify_calls: 2,
      failed_tool_calls: 1,
      started: "2026-12-08 14:22:00",
      total_rows: 5,
    },
  ],
  bypass_calls: Array.from({ length: 20 }, (_, i) => ({
    at: `2026-12-08 12:${String(i).padStart(2, "0")}:00`,
    harness: "claude-code",
    session_id: `sess-bypass-${i}`,
    project_bucket: "agent-introspection",
    command: i === 19 ? "" : "git commit --no-verify",
    outcome: "ok",
    total_rows: 86,
  })),
  verification_kinds: [
    {
      kind: "unit_test",
      harness: "claude-code",
      runs: 410,
      failed: 22,
      explicit: 400,
      failed_rate: 5.5,
      p50_ms: 820,
      p95_ms: 4100,
      caught: 12,
      tasks: 120,
      last_seen: "2026-12-09 10:00:00",
    },
    {
      kind: "typecheck",
      harness: "oh-my-pi",
      runs: 8,
      failed: 1,
      explicit: 8,
      failed_rate: 12.5,
      p50_ms: 300,
      p95_ms: 600,
      caught: 1,
      tasks: 4,
      last_seen: "2026-12-09 09:00:00",
    },
  ],
  policy_denials: [],
  hook_executions: [],
  decisions: [],
};

describe("Verification UX helpers", () => {
  test("computes rounded pp deltas and nice dynamic ceilings", () => {
    expect(displayedDiffPp(0.44, 0.86)).toBe(-0.5);
    expect(priorDeltaText(72.1, 66.0)).toBe("66.0% (+6.1 pp)");
    expect(priorDeltaText(0.4, 0.9)).toBe("0.9% (−0.5 pp)");
    expect(niceRateMax([1.2, 2.8], 5)).toBe(5);
    expect(niceRateMax([16, 21], 30)).toBe(30);
    expect(niceRateMax([31, 42], 30)).toBe(50);
  });

  test("excludes sub-threshold harnesses from Best/Worst pockets", () => {
    const pockets = pickHarnessPockets({
      kpiRows: sampleData["kpi"]!,
      rateKey: "verified_rate",
      numKey: "verified_tasks",
      denKey: "edited_source_tasks",
      minDen: 20,
      higherIsBetter: true,
    });
    expect(pockets.qualifying).toBe(2);
    expect(pockets.best?.harness).toBe("claude-code");
    expect(pockets.worst?.harness).toBe("codex-app-server");
  });

  test("classifies secondary shift using Stable (never Steady)", () => {
    expect(
      classifySecondaryShift({
        recent: 72.1,
        prior: 71.5,
        higherIsBetter: true,
        metricName: "Verified after edit",
      }).label,
    ).toBe("Stable");
    expect(
      classifySecondaryShift({
        recent: 72.1,
        prior: 66.0,
        higherIsBetter: true,
        metricName: "Verified after edit",
      }).label,
    ).toBe("Improving");
    expect(
      classifySecondaryShift({
        recent: 4.5,
        prior: 1.0,
        higherIsBetter: false,
        metricName: "Gate bypasses",
      }).label,
    ).toBe("Worsening");
  });

  test("detects interior gaps only (no phantom idle bridge)", () => {
    expect(
      hasDailyGap([
        { day: "2026-12-01", verify_rate: 70 },
        { day: "2026-12-02", verify_rate: 72 },
      ]),
    ).toBe(false);
    expect(
      hasDailyGap([
        { day: "2026-12-01", verify_rate: 70 },
        { day: "2026-12-03", verify_rate: 72 },
      ]),
    ).toBe(true);
    expect(
      hasDailyGap([
        { day: "2026-12-01", verify_rate: 70 },
        { day: "2026-12-02", verify_rate: null },
        { day: "2026-12-03", verify_rate: 72 },
      ]),
    ).toBe(true);
  });
});

describe("Verification UX views", () => {
  test("renders 4-up highlight strip, Stable vocabulary, and Daily trajectories tab", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification data={sampleData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Abandoned red");
    expect(html).toContain("Verified after edit");
    expect(html).toContain("Post-edit diff");
    expect(html).toContain("Gate bypasses");
    expect(html).toContain("Stable");
    expect(html).not.toContain("Steady");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Codex app-server");
    const highlightsHtml = html.slice(0, html.indexOf("highlights-toggle-btn"));
    expect(highlightsHtml).not.toContain("Oh-My-Pi");
    expect(html).toContain("11-26..12-10 UTC");
    expect(html).toContain('class="toolbar-scope-note"');
    expect(html).toContain(
      'class="highlight-dot highlight-dot-ok verif-dot-positive"',
    );
    expect(html).toContain("Higher ↑");
    expect(html).not.toContain("verif-card-polarity");
    expect(html).toContain("Daily verification rates");
    expect(html).toContain("Daily verification and guardrail activity");
    expect(html).toContain("Abandoned red checks (0–5%)");
    expect(html).toContain("bypass calls");
    expect(html).not.toContain("Idle bridge");
    expect(html).toContain("Low sample (&lt; 20)");
  });

  test("shows single-harness scope footer when harness filter is active", () => {
    const ctx = makeCtx({
      filters: {
        start: "2026-11-26T00:00:00Z",
        end: "2026-12-11T00:00:00Z",
        harness: "claude-code",
        range: 14,
      },
    });
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Verification data={sampleData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Claude Code only");
  });

  test("renders Depth & adoption tab with linked donut, ◇ low-sample key, and diff comparison", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification data={sampleData} initialTab="depth" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Verification depth tiers");
    expect(html).toContain("chart-scope-badge");
    expect(html).toContain("204 of 1,126 edited-source tasks");
    expect(html).toContain("390 of 1,126 edited-source tasks");
    expect(html).toContain("edited tasks");
    expect(html).toContain("Corrected (labelled)");
    expect(html).toContain("Lower correction rate is better ↓");
    expect(html).toContain("◇ Low sample (&lt; 20 labelled follow-ups)");
    expect(html).toContain("Post-edit VCS diff adoption");
    expect(html).toContain("Adoption split");
    expect(html).toContain("30% corr. ↓");
    expect(html).toContain("Edited red");
    expect(html).toContain("is-zero");
    expect(html).toContain("is-alert");
    expect(html).toContain("pm-readout-hint");
  });

  test("excludes low-sample (< 50) diff cohort outliers from correction-rate bar ceiling", () => {
    const withThinSpike: Record<string, Row[]> = {
      ...sampleData,
      vcs_diff: [
        {
          post_edit_vcs_diff: 1,
          tasks: 30,
          share_rate: 15.0,
          corrected_rate: 90.0,
          corrected_n: 9,
          corrected_den: 10,
          abandoned_red_verify: 0,
        },
        {
          post_edit_vcs_diff: 0,
          tasks: 170,
          share_rate: 85.0,
          corrected_rate: 18.0,
          corrected_n: 18,
          corrected_den: 100,
          abandoned_red_verify: 1,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification data={withThinSpike} initialTab="depth" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("30% corr. ↓");
    expect(html).toContain("200 of 1,126 edited-source tasks");
  });

  test("renders Guardrails & audits tab with active sort, row folding, and Policy denials N/A", () => {
    const bypassHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification
          data={sampleData}
          initialTab="guardrails"
          initialSubTab="bypasses"
        />
      </ViewContext.Provider>,
    );
    expect(bypassHtml).toContain("Latest 20 of 86 gate bypass calls");
    expect(bypassHtml).toContain('aria-sort="descending"');
    expect(bypassHtml).toContain("Show the other 5 rows");
    expect(bypassHtml).toContain('<td class="verif-cell-wrap">—</td>');

    const kindsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification
          data={sampleData}
          initialTab="guardrails"
          initialSubTab="kinds"
        />
      </ViewContext.Provider>,
    );
    expect(kindsHtml).toContain("Caught");
    expect(kindsHtml).toContain("◇ Low sample (&lt; 20 explicit runs)");

    const naHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={makeCtx({ registry: policyNotApplicableRegistry })}
      >
        <Verification
          data={sampleData}
          initialTab="guardrails"
          initialSubTab="denials"
        />
      </ViewContext.Provider>,
    );
    expect(naHtml).toContain("Not applicable");
  });

  test("keeps all 6 guardrail sub-tabs visible when the active sub-tab errors or is skipped beyond 90d", () => {
    const errHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={makeCtx({ errors: { hook_executions: "Code: 241 timeout" } })}
      >
        <Verification
          data={sampleData}
          initialTab="guardrails"
          initialSubTab="hooks"
        />
      </ViewContext.Provider>,
    );
    expect(errHtml).toContain("Query failed. Try a shorter range or retry.");
    expect(errHtml).toContain("Abandoned red");
    expect(errHtml).toContain("Gate bypasses");
    expect(errHtml).toContain("Policy denials");
    expect(errHtml).toContain("Verification kinds");
    expect(errHtml).toContain("Lifecycle hooks");
    expect(errHtml).toContain("Approval decisions");

    const skippedHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={makeCtx({
          datasetStatus: { abandoned_tasks: "skipped_historical" },
          coverage: {
            source: "task_diagnostics_snapshot",
            horizonDays: 90,
            horizonStart: "2026-09-11T00:00:00.000Z",
            coveredStart: "2026-09-11T00:00:00.000Z",
            state: "unavailable",
            reason: "verification",
            scope: "datasets",
            datasets: ["abandoned_tasks"],
          },
        })}
      >
        <Verification
          data={sampleData}
          initialTab="guardrails"
          initialSubTab="abandoned"
        />
      </ViewContext.Provider>,
    );
    expect(skippedHtml).toContain("Unavailable beyond 90 days");
    expect(skippedHtml).toContain("Verification kinds");
    expect(skippedHtml).toContain("Lifecycle hooks");
  });

  test("renders Verification kinds Total duration & % of task time, Projects compliance matrix, and window-matched scope_totals", () => {
    const richData: Record<string, Row[]> = {
      ...sampleData,
      kpi: [
        {
          ...sampleData["kpi"]![0],
          duration_seconds: 1000,
        },
        ...sampleData["kpi"]!.slice(1),
      ],
      scope_totals: [
        {
          unfiltered_tasks: 2500,
          unfiltered_tool_calls: 20_000,
          unfiltered_edited_source_tasks: 800,
          unfiltered_labelled_tasks: 400,
        },
      ],
      verification_kinds: [
        {
          kind: "test",
          harness: "claude-code",
          runs: 40,
          explicit: 40,
          failed: 4,
          failed_rate: 10.0,
          p50_ms: 1200,
          p95_ms: 4800,
          total_duration_s: 125.0,
          caught: 3,
          tasks: 30,
          last_seen: "2026-12-10 12:00:00",
        },
      ],
      by_project: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 320,
          edited_source_tasks: 140,
          verified_tasks: 112,
          verify_rate: 80.0,
          abandoned_red_verify: 2,
          gate_bypasses: 5,
          policy_blocked_calls: 1,
          verify_calls: 210,
          verify_duration_s: 180.0,
          duration_seconds: 1800.0,
        },
      ],
    };

    const kindsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification
          data={richData}
          initialTab="guardrails"
          initialSubTab="kinds"
        />
      </ViewContext.Provider>,
    );
    expect(kindsHtml).toContain("Total duration");
    expect(kindsHtml).toContain("% of task time");
    expect(kindsHtml).toContain("12.5%");

    const projectsCtx = makeCtx({
      viewHref: (id, next) =>
        `/${id}${next?.project_bucket ? `?project_bucket=${next.project_bucket}` : ""}`,
    });
    const projectsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={projectsCtx}>
        <Verification data={richData} initialTab="projects" />
      </ViewContext.Provider>,
    );
    expect(projectsHtml).toContain("Project compliance and bypass matrix");
    expect(projectsHtml).toContain("agent-introspection");
    expect(projectsHtml).toContain("112 / 140");
    expect(projectsHtml).toContain("10.0% of task time");
    expect(projectsHtml).toContain(
      'href="/verification?project_bucket=agent-introspection"',
    );

    const depthHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification data={richData} initialTab="depth" />
      </ViewContext.Provider>,
    );
    expect(depthHtml).toContain("204 of 800 edited-source tasks");

    const dailyHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <Verification data={richData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(dailyHtml).toContain("1,126 of 2,500 tasks");
  });

  test("#213/#216 distinguishes No recent from No prior and respects active-days window labels", () => {
    const noRecent = classifySecondaryShift({
      recent: null,
      prior: 50.0,
      higherIsBetter: true,
      metricName: "Verified after edit",
      windowMode: "calendar",
    });
    expect(noRecent.label).toBe("No recent");
    expect(noRecent.tip).toContain("Prior 42d baseline: 50.0%");

    const noPrior = classifySecondaryShift({
      recent: 70.0,
      prior: null,
      higherIsBetter: true,
      metricName: "Verified after edit",
      windowMode: "active",
    });
    expect(noPrior.label).toBe("No prior");
    expect(noPrior.tip).toContain("prior 42-active-day baseline");

    const activeHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={makeCtx({
          filters: {
            start: "2026-06-15T00:00:00Z",
            end: "2026-12-11T00:00:00Z",
            harness: "",
            range: 180,
            window_mode: "active",
          },
        })}
      >
        <Verification data={sampleData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(activeHtml).toContain("Prior 42 active days");
    expect(activeHtml).toContain("Prior 42 active-day avg");
    expect(activeHtml).not.toContain("Prior 42d avg");
    expect(activeHtml).not.toContain("Trailing 14d vs. prior 42d");
  });

  test("#214 omits misleading Scope: 0 of N badge when verify_depth/vcs_diff are skipped_historical", () => {
    const skippedCtx = makeCtx({
      datasetStatus: {
        verify_depth: "skipped_historical",
        vcs_diff: "skipped_historical",
      },
      coverage: {
        source: "task_diagnostics_snapshot",
        horizonDays: 90,
        horizonStart: "2026-09-11T00:00:00.000Z",
        coveredStart: "2026-09-11T00:00:00.000Z",
        state: "unavailable",
        reason: "verification",
        scope: "datasets",
        datasets: ["verify_depth", "vcs_diff"],
      },
    });
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={skippedCtx}>
        <Verification
          data={{ ...sampleData, verify_depth: [], vcs_diff: [] }}
          initialTab="depth"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Unavailable beyond 90 days");
    expect(html).not.toContain("chart-scope-badge");
    expect(html).not.toContain("0 of 1,126 edited-source tasks");
  });

  test("#215 sorts Tool, Verification kind, and Harness by displayed label and nullable numerics last", () => {
    const toolsSorted = sortAuditRowsForSubTab(
      "denials",
      [
        { tool: "bash" },
        { tool: "ask" },
        { tool: "edit" },
        { tool: "eval" },
        { tool: "write" },
      ],
      "tool",
      "asc",
    );
    expect(toolsSorted.map((r) => r["tool"])).toEqual([
      "ask",
      "eval",
      "edit",
      "write",
      "bash",
    ]);

    const kindsSorted = sortAuditRowsForSubTab(
      "kinds",
      [
        { kind: "ci_remote", total_duration_s: null },
        { kind: "build", total_duration_s: 30 },
        { kind: "unit_test", total_duration_s: 10 },
      ],
      "kind",
      "asc",
    );
    expect(kindsSorted.map((r) => r["kind"])).toEqual([
      "build",
      "ci_remote",
      "unit_test",
    ]);

    const durAsc = sortAuditRowsForSubTab(
      "kinds",
      [
        { kind: "ci_remote", total_duration_s: null },
        { kind: "build", total_duration_s: 30 },
        { kind: "unit_test", total_duration_s: 10 },
      ],
      "total_duration_s",
      "asc",
    );
    expect(durAsc.map((r) => r["kind"])).toEqual([
      "unit_test",
      "build",
      "ci_remote",
    ]);

    const harnessesDesc = sortAuditRowsForSubTab(
      "decisions",
      [
        { harness: "codex-app-server" },
        { harness: "codex_exec" },
        { harness: "codex_cli_rs" },
      ],
      "harness",
      "desc",
    );
    expect(harnessesDesc.map((r) => r["harness"])).toEqual([
      "codex_exec",
      "codex_cli_rs",
      "codex-app-server",
    ]);
  });
});
