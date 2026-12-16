import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../components";
import type { Registry, Row, ViewId } from "../contracts";
import { VIEWS } from "../routes";
import { CostMapVisuals } from "./cost/map-visuals";
import { InstructionMapVisuals } from "./instruction/map-visuals";
import { SafetyMapVisuals } from "./safety/map-visuals";
import { VerificationMapVisuals } from "./verification/map-visuals";

const REGISTRY: Registry = {
  signals: [],
  support: [],
  routes: [],
  strays: [],
  exclusions: [],
  hidden: [],
  harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
};

const CTX: ViewContextValue = {
  registry: REGISTRY,
  filters: {
    start: "2026-11-15T00:00:00.000Z",
    end: "2026-12-15T00:00:00.000Z",
    harness: "",
    bucket_class: "code_repo",
    window_mode: "calendar",
  },
  minRateN: 20,
  viewHref: (view, f) =>
    `/${view === "overview" ? "" : view}${f?.project_bucket ? `?project_bucket=${f.project_bucket}` : ""}`,
  sessionHref: (harness, sessionId) =>
    `/session?harness=${harness}&session_id=${sessionId}`,
  navigate: () => {},
  errors: {},
  contributions: {},
};

const render = (node: ReactElement) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={CTX}>{node}</ViewContext.Provider>,
  );

describe("Theme tab ordering (Map/Overview first, Daily trajectories last)", () => {
  const cases: readonly { id: ViewId; first: string; last: string }[] = [
    {
      id: "verification",
      first: "Verification map",
      last: "Daily trajectories",
    },
    { id: "instruction", first: "Instruction map", last: "Daily trajectories" },
    { id: "tools", first: "Tools map", last: "Daily trajectories" },
    { id: "models", first: "Models map", last: "Daily trajectories" },
    {
      id: "context",
      first: "Context &amp; cache mix",
      last: "Daily trajectories",
    },
    {
      id: "friction",
      first: "Attribution &amp; regimes",
      last: "Daily trajectories",
    },
    { id: "cost", first: "Cost breakdown", last: "Daily trajectories" },
    { id: "safety", first: "Safety map", last: "Daily trajectories" },
  ];

  for (const { id, first, last } of cases) {
    test(`${id} opens on "${first}" and places "${last}" last`, () => {
      const Component = VIEWS.find((v) => v.id === id)!.component;
      const html = render(<Component data={{}} />);
      const tabMatches = [
        ...html.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g),
      ].map((m) => m[1]!);
      expect(tabMatches[0]).toBe(first);
      expect(tabMatches[tabMatches.length - 1]).toBe(last);
    });
  }
});

describe("Theme map visual modules", () => {
  test("VerificationMapVisuals renders QuadrantScatter, 5-axis ComparisonRadar, and unified project dropdown", () => {
    const rows: Row[] = [
      {
        project_bucket: "agent-introspection",
        tasks: 60,
        edited_source_tasks: 40,
        verified_tasks: 36,
        verify_rate: 90,
        abandoned_red_verify: 2,
        gate_bypasses: 0,
        policy_blocked_calls: 1,
        verify_duration_s: 300,
        duration_seconds: 3000,
      },
      {
        project_bucket: "core-api",
        tasks: 50,
        edited_source_tasks: 30,
        verified_tasks: 18,
        verify_rate: 60,
        abandoned_red_verify: 6,
        gate_bypasses: 2,
        policy_blocked_calls: 0,
        verify_duration_s: 450,
        duration_seconds: 2500,
      },
    ];
    const html = render(<VerificationMapVisuals rows={rows} minRateN={20} />);
    expect(html).toContain("Verification map");
    expect(html).toContain("Project vs median");
    expect(html).toContain("All projects median · 0–100");
    expect(html).toContain('aria-label="Inspect project on radar"');
    expect(html).toContain(
      '<option value="" selected="">All projects (2)</option>',
    );
    expect(html).not.toContain("Filter to agent-introspection");
    expect(html).toContain("Verified after edit");
    expect(html).toContain("Gate discipline");
  });

  test("InstructionMapVisuals renders QuadrantScatter and 5-axis ComparisonRadar", () => {
    const html = render(
      <InstructionMapVisuals
        minRateN={20}
        items={[
          {
            bucket: "agent-introspection",
            tasks: 60,
            loadsPerTask: 1.4,
            labelled: 32,
            ignoredRate: 6.2,
            missedRate: 4.5,
            compactions: 6,
          },
          {
            bucket: "core-api",
            tasks: 45,
            loadsPerTask: 2.8,
            labelled: 24,
            ignoredRate: 14.0,
            missedRate: 11.2,
            compactions: 14,
          },
        ]}
      />,
    );
    expect(html).toContain("Instruction map");
    expect(html).toContain("Project vs median");
    expect(html).toContain("Rule adherence");
    expect(html).toContain("Context recall");
    expect(html).toContain('aria-label="Inspect project on radar"');
    expect(html).toContain(
      '<option value="" selected="">All projects (2)</option>',
    );
    expect(html).toContain("All projects median · 0–100");
    expect(html).not.toContain("Filter to agent-introspection");
  });

  test("SafetyMapVisuals renders exposure mix Donut, QuadrantScatter, and 5-axis ComparisonRadar", () => {
    const byProject: Row[] = [
      {
        project_bucket: "agent-introspection",
        tasks: 80,
        sessions: 25,
        flagged_sessions: 3,
        tool_calls: 1200,
        secret_exposures: 1,
        fixture_warnings: 2,
        pii_exposures: 0,
        tool_refusals: 4,
        sensitive_access: 3,
      },
      {
        project_bucket: "core-api",
        tasks: 55,
        sessions: 18,
        flagged_sessions: 6,
        tool_calls: 900,
        secret_exposures: 3,
        fixture_warnings: 1,
        pii_exposures: 2,
        tool_refusals: 5,
        sensitive_access: 4,
      },
    ];
    const html = render(
      <SafetyMapVisuals
        byProject={byProject}
        toolRefusalsMissing={null}
        panelSignals={["safety.secret_exposures", "safety.tool_refusals"]}
      />,
    );
    expect(html).toContain("Safety event mix");
    expect(html).toContain("Safety map");
    expect(html).toContain("Project vs median");
    expect(html).toContain("Secret hygiene");
    expect(html).toContain("Darker &amp; larger = more tasks");
    expect(html).toContain("80 tasks");
    expect(html).toContain("events/1k calls");
    expect(html).toContain("secret+PII");
    expect(html).toContain('aria-label="Inspect project on radar"');
    expect(html).toContain(
      '<option value="" selected="">All projects (2)</option>',
    );
    expect(html).toContain("All projects median · 0–100");
    expect(html).not.toContain("Filter to agent-introspection");
  });

  test("CostMapVisuals renders Cost efficiency map quadrant for multi-project buckets", () => {
    const rows: Row[] = [
      {
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        tasks: 50,
        clean_interactive_tasks: 42,
        total_tokens: 12_000_000,
        errored_tokens: 400_000,
        tokens_per_task: 240_000,
      },
      {
        project_bucket: "core-api",
        bucket_class: "code_repo",
        tasks: 35,
        clean_interactive_tasks: 25,
        total_tokens: 18_000_000,
        errored_tokens: 3_600_000,
        tokens_per_task: 514_000,
      },
    ];
    const html = render(<CostMapVisuals rows={rows} />);
    expect(html).toContain("Cost efficiency map");
    expect(html).toContain("Tokens per task (leaner right");
    expect(html).toContain("Errored token share (cleaner up");
  });

  test("keeps Quadrant and Radar always present when 1 project or 0 rows are in scope", () => {
    const singleVerif = render(
      <VerificationMapVisuals
        minRateN={20}
        rows={[
          {
            project_bucket: "solo-repo",
            tasks: 25,
            edited_source_tasks: 12,
            verified_tasks: 9,
            verify_rate: 75,
            abandoned_red_verify: 1,
            gate_bypasses: 0,
            policy_blocked_calls: 0,
            verify_duration_s: 120,
            duration_seconds: 1200,
          },
        ]}
      />,
    );
    expect(singleVerif).toContain("verif-map-quadrant");
    expect(singleVerif).toContain("verif-map-radar");
    expect(singleVerif).toContain("solo-repo");

    const emptyVerif = render(
      <VerificationMapVisuals minRateN={20} rows={[]} />,
    );
    expect(emptyVerif).toContain("verif-map-quadrant");
    expect(emptyVerif).toContain("verif-map-radar");

    const singleInstr = render(
      <InstructionMapVisuals
        minRateN={20}
        items={[
          {
            bucket: "solo-repo",
            tasks: 30,
            loadsPerTask: 1.5,
            labelled: 18,
            ignoredRate: 5.5,
            missedRate: 2.0,
            compactions: 3,
          },
        ]}
      />,
    );
    expect(singleInstr).toContain("instr-map-quadrant");
    expect(singleInstr).toContain("instr-map-radar");

    const singleSafety = render(
      <SafetyMapVisuals
        byProject={[
          {
            project_bucket: "solo-repo",
            sessions: 10,
            flagged_sessions: 1,
            tool_calls: 500,
            secret_exposures: 0,
            fixture_warnings: 1,
            pii_exposures: 0,
            tool_refusals: 1,
            sensitive_access: 1,
          },
        ]}
        toolRefusalsMissing={null}
        panelSignals={["safety.secret_exposures", "safety.tool_refusals"]}
      />,
    );
    expect(singleSafety).toContain("safety-map-quadrant");
    expect(singleSafety).toContain("safety-map-radar");

    const singleCost = render(
      <CostMapVisuals
        rows={[
          {
            project_bucket: "solo-repo",
            bucket_class: "code_repo",
            tasks: 20,
            clean_interactive_tasks: 18,
            total_tokens: 4_000_000,
            errored_tokens: 200_000,
            tokens_per_task: 200_000,
          },
        ]}
      />,
    );
    expect(singleCost).toContain("cost-map-quadrant");
  });
});
