import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../components";
import type { Filters, Registry } from "../contracts";
import { ContextModelsTab } from "./context/models";
import { ModelDriftPanel } from "./models/drift";
import { ToolsBreakdownSection } from "./tools/breakdown";

const FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const CTX: ViewContextValue = {
  registry: {
    signals: [],
    routes: [],
    support: [],
    exclusions: [],
    hidden: [],
    harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
  } as unknown as Registry,
  filters: FILTERS,
  contributions: {},
  errors: {},
  minRateN: 20,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => {},
};

const renderWithCtx = (el: ReactElement) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={CTX}>{el}</ViewContext.Provider>,
  );

describe("dashboard UX polish regressions", () => {
  test("ModelDriftPanel omits clipped header alert pill while keeping status column and footer count", () => {
    const html = renderWithCtx(
      <ModelDriftPanel
        rows={[
          {
            harness: "claude-code",
            model: "claude-opus-5-5",
            recent_tasks: 30,
            prior_tasks: 748,
            recent_error_rate: 0,
            prior_error_rate: 1.3,
            recent_tool_fail_rate: 0.8,
            prior_tool_fail_rate: 1.7,
            drift_alert: 0,
          },
        ]}
        windowMode="calendar"
      />,
    );
    expect(html).not.toContain("No active alerts");
    expect(html).toContain("0 active drift alerts");
    expect(html).toContain("Stable");
  });

  test("ToolsBreakdownSection puts Reliability by harness above Recurring error clusters with full preview strip", () => {
    const html = renderWithCtx(
      <ToolsBreakdownSection
        errorCategories={[]}
        errorClusters={[
          {
            cluster_key: "c1",
            representative:
              "ENOENT: no such file or directory, open '/very/long/path/config.toml'",
            error_category: "file_not_found",
            top_command: "cat",
            calls: 14,
            tasks: 5,
            harnesses: ["claude-code"],
          },
        ]}
        kpiRows={[
          {
            harness: "claude-code",
            tasks: 40,
            tool_calls: 200,
            explicit_outcome_calls: 200,
            failed_tool_calls: 4,
            failure_rate: 2.0,
            env_failure_calls: 1,
            env_failure_rate: 0.5,
          },
        ]}
      />,
    );
    const harnessIdx = html.indexOf(
      'aria-label="Tool reliability comparison by harness"',
    );
    const clustersIdx = html.indexOf('aria-label="Recurring error clusters"');
    expect(harnessIdx).toBeGreaterThan(-1);
    expect(clustersIdx).toBeGreaterThan(-1);
    expect(harnessIdx).toBeLessThan(clustersIdx);
    expect(html).toContain("tools-cluster-preview");
  });

  test("ContextModelsTab puts Uncached input & write mix first and splits Model cache comparison from cohort breakdown", () => {
    const html = renderWithCtx(
      <ContextModelsTab
        kpiRows={[
          {
            harness: "claude-code",
            tasks: 40,
            input_tokens: 10_000_000,
            uncached_input_tokens: 1_000_000,
            cache_creation_input: 200_000,
            cache_hit_rate: 90,
          },
        ]}
        byModel={[
          {
            harness: "claude-code",
            model: "claude-opus-5-5",
            tasks: 40,
            input_tokens: 10_000_000,
            uncached_input_tokens: 1_000_000,
            cache_creation_input: 200_000,
            cache_hit_rate: 90,
            cache_cliff_rate: 12,
          },
        ]}
        registryUnsupported={false}
        minRateN={20}
      />,
    );
    const mixIdx = html.indexOf("Uncached input and write mix");
    const mapIdx = html.indexOf("Model cache comparison");
    const tableIdx = html.indexOf("Cache efficiency by model &amp; harness");
    expect(mixIdx).toBeGreaterThan(-1);
    expect(mapIdx).toBeGreaterThan(mixIdx);
    expect(tableIdx).toBeGreaterThan(mapIdx);
  });
});
