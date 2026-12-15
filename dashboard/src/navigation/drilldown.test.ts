import { describe, expect, test } from "bun:test";
import type { Filters } from "../contracts";
import {
  driverDrilldown,
  mergeDrilldownFilters,
  pillarDrilldownQuery,
  themeDrilldownQuery,
} from "./drilldown";
import {
  extractViewTaskScope,
  formatTaskScope,
} from "../visualizations/chart-scope";
import {
  DAY_KEY_MOVES,
  resolveInspectionKey,
  toggleInspectionPin,
} from "../visualizations/useChartInspection";

const BASE_FILTERS: Filters = {
  start: "2026-11-01T00:00:00Z",
  end: "2026-12-01T00:00:00Z",
  harness: "",
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

describe("useChartInspection state helpers", () => {
  test("supports click-to-pin A -> B -> C -> toggle-off without getting stuck", () => {
    const p1 = toggleInspectionPin(null, "2026-12-01");
    expect(p1).toBe("2026-12-01");
    const p2 = toggleInspectionPin(p1, "2026-12-05");
    expect(p2).toBe("2026-12-05");
    const p3 = toggleInspectionPin(p2, "2026-12-10");
    expect(p3).toBe("2026-12-10");
    expect(toggleInspectionPin(p3, "2026-12-10")).toBeNull();
  });

  test("resolves precedence hovered > keyboard > pinned > synced and keyboard moves clamp cleanly", () => {
    expect(
      resolveInspectionKey({
        hovered: "d3",
        keyboard: "d2",
        pinned: "d1",
        synced: "d0",
      }),
    ).toBe("d3");
    expect(
      resolveInspectionKey({
        hovered: null,
        keyboard: null,
        pinned: "d1",
        synced: "d0",
      }),
    ).toBe("d1");
    expect(DAY_KEY_MOVES["ArrowRight"]!(2, 5)).toBe(3);
    expect(DAY_KEY_MOVES["ArrowLeft"]!(0, 5)).toBe(0);
    expect(DAY_KEY_MOVES["End"]!(1, 5)).toBe(5);
  });
});

describe("universal task scope helpers", () => {
  test("extracts root task filtered and unfiltered totals and formats X of Y tasks", () => {
    const scope = extractViewTaskScope({
      kpi: [{ harness: "", tasks: 4326 }],
      scope_totals: [{ unfiltered_tasks: 7743 }],
    });
    expect(scope).toEqual({ filtered: 4326, unfiltered: 7743 });
    expect(formatTaskScope(scope!.filtered, scope!.unfiltered)).toBe(
      "4,326 of 7,743 tasks",
    );
    expect(formatTaskScope(4326, 4326)).toBe("4,326 of 4,326 tasks");
    expect(formatTaskScope(4326, null)).toBe("4,326 tasks");
  });
});

describe("cross-page drilldown helpers", () => {
  test("reconciles project_bucket with bucket_class and routes compactions to Context", () => {
    const merged = mergeDrilldownFilters(BASE_FILTERS, {
      project_bucket: "agent-rails",
    });
    expect(merged.project_bucket).toBe("agent-rails");
    expect(merged.bucket_class).toBe("code_generation");

    const nonCode = mergeDrilldownFilters(BASE_FILTERS, {
      project_bucket: "eval:test-guidance",
    });
    expect(nonCode.project_bucket).toBe("eval:test-guidance");
    expect(nonCode.bucket_class).toBe("all");

    const comp = driverDrilldown("compactions", "instruction");
    expect(comp.view).toBe("context");
    expect(comp.query["tab"]).toBe("daily");
    expect(comp.query["focus"]).toBe("context-daily-volume");

    expect(themeDrilldownQuery("TH-01")).toEqual({
      tab: "guardrails",
      sub: "abandoned",
      focus: "verif-guardrails",
    });
    expect(pillarDrilldownQuery("context")).toEqual({
      tab: "models",
      focus: "context-models",
    });
  });
});
