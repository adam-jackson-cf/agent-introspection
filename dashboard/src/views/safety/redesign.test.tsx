import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import { Safety, type SafetyTab } from ".";
import { buildSafetyMixSlices } from "./map-model";
import { SafetyEventDrawer } from "../session/safety-drawer";
import { SessionSafetyTab } from "../session/safety";
import { HeroDelta } from "../../visualizations/hero-delta";
import { columnTipFor } from "../../visualizations/column-tips";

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
    harnesses: [{ harness: "codex_exec", label: "Codex exec", enabled: 1 }],
    enabled_harnesses: ["codex_exec"],
  } as unknown as Registry,
  filters: FILTERS,
  contributions: {},
  errors: {},
  datasetStatus: {},
  minRateN: 20,
  sessionHref: (h, id) => `/session/${h}/${id}`,
  viewHref: () => "/safety",
  navigate: () => {},
};

const SAMPLE_DATA: Record<string, Row[]> = {
  summary: [
    {
      sessions: 100,
      tool_calls: 50_100,
      secret_events: 25,
      fixture_warning_events: 14,
      pii_events: 131,
      refusal_events: 110,
      sensitive_events: 30,
      flagged_sessions: 74,
    },
  ],
  by_project: [
    {
      project_bucket: "oh-my-pi-config",
      bucket_class: "code_generation",
      secret_exposures: 25,
      fixture_warnings: 14,
      pii_exposures: 131,
      tool_refusals: 110,
      sensitive_access: 30,
      tool_calls: 50_100,
      flagged_sessions: 74,
      sessions: 361,
    },
  ],
  by_tool: [
    {
      tool_name: "exec_command",
      command_head: "git",
      secret_events: 6,
      refusal_events: 0,
      pii_events: 10,
      sensitive_events: 1,
      total_events: 17,
      sessions: 15,
      top_kind: "email",
    },
  ],
  by_task_type: [
    {
      task_type: "code_change",
      secret_events: 4,
      pii_events: 12,
      refusal_events: 8,
      sensitive_events: 2,
      flagged_sessions: 9,
      tasks: 50,
    },
  ],
  by_model: [
    {
      model: "gpt-6.2-sol",
      harness: "codex_exec",
      secret_events: 19,
      fixture_warning_events: 12,
      pii_events: 117,
      refusal_events: 14,
      sensitive_events: 11,
      tool_calls: 5745,
      sessions: 45,
    },
  ],
  sessions: [
    {
      harness: "codex_exec",
      session_id: "019c1111-2222-3333-4444-555566667777",
      project_bucket: "oh-my-pi-config",
      secret_events: 3,
      fixture_warning_events: 0,
      pii_events: 2,
      refusal_events: 1,
      sensitive_events: 1,
      top_tool: "exec_command",
      context_sample: ".env.local",
      kinds: ["aws_key", "email"],
      last_event_at: "2026-12-09 14:25:00",
    },
  ],
};

function renderSafety(tab: SafetyTab): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={CTX}>
      <Safety data={SAMPLE_DATA} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Safety & Session UX redesign contracts", () => {
  test("Exposure family donut slices include risk and false-positive audit hover tips", () => {
    const { slices } = buildSafetyMixSlices(SAMPLE_DATA["by_project"]!, null);
    expect(slices.length).toBe(5);
    for (const slice of slices) {
      expect(typeof slice.tip).toBe("string");
      expect(String(slice.tip ?? "").length).toBeGreaterThan(25);
    }
    expect(slices.find((s) => s.id === "secrets")?.tip).toContain(
      "false positive",
    );
  });

  test("Safety toolbar places session-scope toggle to the right of baseline copy without dotted underline", () => {
    const html = renderSafety("causes");
    const baselineIdx = html.indexOf("Baseline:");
    const toggleIdx = html.indexOf("safety-toolbar-seg");
    expect(baselineIdx).toBeGreaterThan(-1);
    expect(toggleIdx).toBeGreaterThan(baselineIdx);
    expect(html).toContain("safety-count-trigger");
    expect(html).not.toContain("spark-expand-btn");
  });

  test("Flagged sessions omits Harness, uses coloured swatches + legend, dropdown filter, and puts View last", () => {
    const html = renderSafety("sessions");
    expect(html).toContain('id="safety-flagged-sessions"');
    expect(html).not.toContain(">Harness<");
    expect(html).not.toContain("metadata only");
    expect(html).toContain("safety-legend-bar");
    expect(html).toContain("safety-swatch-icon");
    expect(html).toContain("ui-filter-select");
    expect(html).toContain(">View<");
    const headerMatch = html.match(/<thead><tr>(.*?)<\/tr><\/thead>/);
    expect(headerMatch?.[1]).toBeDefined();
    expect(headerMatch![1]!).toMatch(
      /<span>Session<\/span><\/span><span[^>]*>[^<]*<\/span><\/span><\/th>$/,
    );
  });

  test("Session safety tab merges Family+Trigger into coloured Trigger, single-row dropdowns, and snippet drawer", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <SessionSafetyTab
          safetyRows={[
            {
              at: "2026-12-09 14:25:00",
              event_family: "secret_exposure",
              exposure_tier: "compromise",
              kind: "aws_key",
              surface: "tool_output",
              tool_name: "exec_command",
              command_head: "cat",
              snippet: "AWS_KEY=[REDACTED:aws_key] in deploy.sh",
              targets: "deploy.sh",
              detail: "codex.tool_result",
            },
          ]}
          totalSafety={1}
          selectedTurnLabel={null}
          onClearTurn={() => {}}
          onJumpCalls={() => {}}
        />
      </ViewContext.Provider>,
    );
    expect(html).not.toContain(">Family<");
    expect(html).toContain("<span>Trigger</span>");
    expect(html).toContain("safety-legend-bar");
    expect(html).toContain("Filter session safety events by family");
    expect(html).toContain("Filter session safety events by tier");
    expect(html).toContain("spark-expand-btn");

    const drawerWithSnippet = renderToStaticMarkup(
      <SafetyEventDrawer
        row={{
          at: "2026-12-09 14:25:00",
          event_family: "secret_exposure",
          exposure_tier: "compromise",
          kind: "aws_key",
          surface: "tool_output",
          snippet: "AWS_KEY=[REDACTED:aws_key] in deploy.sh",
          targets: "deploy.sh",
          detail: "codex.tool_result",
        }}
        onJumpCalls={() => {}}
      />,
    );
    expect(drawerWithSnippet).toContain(
      "AWS_KEY=[REDACTED:aws_key] in deploy.sh",
    );
    expect(drawerWithSnippet).toContain("Inspect tool calls");

    const drawerWithoutSnippet = renderToStaticMarkup(
      <SafetyEventDrawer
        row={{
          at: "2026-12-09 14:25:00",
          event_family: "pii_exposure",
          exposure_tier: "compromise",
          kind: "email",
          surface: "tool_output",
          detail: "codex.tool_result",
        }}
      />,
    );
    expect(drawerWithoutSnippet).toContain(
      "No redacted text snippet was captured",
    );
  });

  test("HeroDelta renders green/red directional arrows with amount and grey dash when flat or missing", () => {
    const goodDrop = renderToStaticMarkup(
      <HeroDelta current={4.2} prior={6.3} direction="lower" />,
    );
    expect(goodDrop).toContain("hero-delta is-good");
    expect(goodDrop).toContain("▼");
    expect(goodDrop).toContain("−2.1 pp");

    const badRise = renderToStaticMarkup(
      <HeroDelta current={8.5} prior={5.0} direction="lower" />,
    );
    expect(badRise).toContain("hero-delta is-bad");
    expect(badRise).toContain("▲");
    expect(badRise).toContain("+3.5 pp");

    const flatZero = renderToStaticMarkup(
      <HeroDelta current={5.0} prior={5.0} direction="higher" />,
    );
    expect(flatZero).toContain("hero-delta is-flat");
    expect(flatZero).toContain("—");

    expect(columnTipFor("Correction kind")).toContain("follow-up correction");
    expect(columnTipFor("Outcome")).toContain("Terminal state");
    expect(columnTipFor("Started (UTC)")).toContain("UTC timestamp");
    expect(columnTipFor("Duration")).toContain("wall-clock");
  });
});
