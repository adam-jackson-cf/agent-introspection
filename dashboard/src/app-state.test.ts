import { describe, expect, test } from "bun:test";
import type {
  FacetsResponse,
  SessionResponse,
  ViewResponse,
} from "./contracts";
import {
  EMPTY_FACETS,
  fetchFacets,
  fetchRegistry,
  matchingSession,
  matchingView,
  registryUrl,
  visibleFailure,
} from "./app-data";
import {
  ALL_TIME_DAYS,
  DEFAULT_DAYS,
  LONG_RANGE_VIEWS,
  MAX_STANDARD_RANGE_DAYS,
  apiQuery,
  clampFiltersForView,
  filterQuery,
  lastDays,
  presetFor,
  presetsForView,
  readFilters,
  sessionQuery,
  supportsLongRange,
} from "./app-state";
import {
  bucketClassLabel,
  fmtRatio,
  fmtSeconds,
  fmtUsd,
  maybe,
  trendStateLabel,
  verifyDepthLabel,
  windowModeLabel,
} from "./format";
import {
  NAV_STAGES,
  locationSupportsLongRange,
  readLocation,
  stageOfLocation,
} from "./routes";

const WEEK = {
  start: "2026-09-24T12:00:00.000Z",
  end: "2026-10-01T12:00:00.000Z",
  harness: "" as const,
};

describe("visibleFailure", () => {
  test("a registry failure stays visible while the view failure is cleared", () => {
    expect(visibleFailure("registry down", "")).toBe("registry down");
  });
  test("a view failure shows once the registry has loaded", () => {
    expect(visibleFailure("", "view broke")).toBe("view broke");
  });
});

describe("live presets", () => {
  test("a preset is named by its range, not by the window's length", () => {
    expect(presetFor({ ...WEEK, range: 7 })).toBe("Last 7 days");
    expect(presetFor(WEEK)).toBe("Custom range");
  });
  test("a preset link carries its length, so reopening it ends at the new now", () => {
    const query = filterQuery({ ...lastDays(30), harness: "", range: 30 });
    expect(query.get("range")).toBe("30");
    expect(query.has("start")).toBe(false);
    expect(query.has("end")).toBe(false);
  });
  test("All leaves no empty harness parameter; a named harness is kept", () => {
    expect(filterQuery({ ...WEEK, range: 7 }).has("harness")).toBe(false);
    expect(filterQuery({ ...WEEK, harness: "codex_exec" }).get("harness")).toBe(
      "codex_exec",
    );
  });
  test("a custom range link keeps its fixed window", () => {
    const query = filterQuery(WEEK);
    expect(query.get("start")).toBe(WEEK.start);
    expect(query.get("end")).toBe(WEEK.end);
    expect(query.has("range")).toBe(false);
  });
  test("the API always receives the resolved window", () => {
    const query = apiQuery({ ...WEEK, range: 7 });
    expect(query.get("start")).toBe(WEEK.start);
    expect(query.get("end")).toBe(WEEK.end);
    expect(query.has("range")).toBe(false);
  });
});

const loc = (session: string) =>
  ({ kind: "session", harness: "oh-my-pi", session }) as never;

describe("matchingSession", () => {
  const response: SessionResponse = {
    harness: "oh-my-pi",
    session: "a",
    queriedAt: "2026-10-01T00:00:00Z",
    data: {},
  };
  test("accepts the requested session", () => {
    expect(matchingSession(loc("a"), response)).toBe(response);
  });
  test("rejects the previous session's response", () => {
    expect(matchingSession(loc("b"), response)).toBeNull();
  });
});

describe("session harness isolation", () => {
  test("opening a session with All harnesses does not leak the session harness into global filters", () => {
    const query = sessionQuery({ ...WEEK, range: 7 }, "claude-code", "s1");
    expect(query.get("harness")).toBe("claude-code");
    expect(query.get("session")).toBe("s1");
    expect(query.has("filter_harness")).toBe(false);
    expect(readFilters(`?${query}`, "/session").harness).toBe("");
  });

  test("opening a session preserves an active global harness filter via filter_harness", () => {
    const query = sessionQuery(
      { ...WEEK, range: 7, harness: "oh-my-pi" },
      "claude-code",
      "s1",
    );
    expect(query.get("harness")).toBe("claude-code");
    expect(query.get("filter_harness")).toBe("oh-my-pi");
    expect(readFilters(`?${query}`, "/session").harness).toBe("oh-my-pi");
  });

  test("a bookmarked session URL keeps All harnesses, while view URLs still read harness", () => {
    expect(
      readFilters("?harness=claude-code&session=s1", "/session").harness,
    ).toBe("");
    expect(readFilters("?range=7&harness=claude-code", "/tools").harness).toBe(
      "claude-code",
    );
  });
});

describe("registry refresh", () => {
  test("initial load uses /api/registry and reloads bypass cache with refresh=1", async () => {
    expect(registryUrl(0)).toBe("/api/registry");
    expect(registryUrl(1)).toBe("/api/registry?refresh=1");
    expect(registryUrl(2)).toBe("/api/registry?refresh=1");
    const requested: string[] = [];
    const valid = {
      signals: [],
      support: [],
      routes: [],
      strays: [],
      exclusions: [],
      harnesses: [],
      hidden: [],
    };
    await fetchRegistry(1, new AbortController().signal, async (url) => {
      requested.push(url);
      return valid;
    });
    expect(requested).toEqual(["/api/registry?refresh=1"]);
  });
});

describe("formatters", () => {
  test("fmtSeconds promotes values cleanly across unit boundaries", () => {
    expect(fmtSeconds(null)).toBe("—");
    expect(fmtSeconds(0)).toBe("0.0 s");
    expect(fmtSeconds(9.94)).toBe("9.9 s");
    expect(fmtSeconds(9.95)).toBe("10 s");
    expect(fmtSeconds(9.96)).toBe("10 s");
    expect(fmtSeconds(9.99)).toBe("10 s");
    expect(fmtSeconds(59.4)).toBe("59 s");
    expect(fmtSeconds(59.5)).toBe("1.0 min");
    expect(fmtSeconds(59.96)).toBe("1.0 min");
    expect(fmtSeconds(59.99)).toBe("1.0 min");
    expect(fmtSeconds(3596.9)).toBe("59.9 min");
    expect(fmtSeconds(3597)).toBe("1.0 h");
    expect(fmtSeconds(3599.9)).toBe("1.0 h");
    expect(fmtSeconds(3600)).toBe("1.0 h");
  });

  test("maybe returns null for blank or non-finite inputs and keeps finite numbers", () => {
    expect(maybe(null)).toBeNull();
    expect(maybe(undefined)).toBeNull();
    expect(maybe("")).toBeNull();
    expect(maybe("   ")).toBeNull();
    expect(maybe("abc")).toBeNull();
    expect(maybe(Number.NaN)).toBeNull();
    expect(maybe(Number.POSITIVE_INFINITY)).toBeNull();
    expect(maybe(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(maybe(0)).toBe(0);
    expect(maybe("0")).toBe(0);
    expect(maybe("42.5")).toBe(42.5);
    expect(maybe(-3)).toBe(-3);
  });

  test("Dashboard v2 human label and currency/ratio formatters never leak raw snake_case", () => {
    expect(trendStateLabel("worsening_emerging")).toBe("Worsening (emerging)");
    expect(trendStateLabel("insufficient_history")).toBe(
      "Insufficient history",
    );
    expect(bucketClassLabel("code_repo")).toBe("Code repository");
    expect(bucketClassLabel("eval_sandbox")).toBe("Evaluation sandbox");
    expect(verifyDepthLabel("V_GREEN_FULL_GATE")).toBe("Full gate green");
    expect(verifyDepthLabel("V_NONE")).toBe("No verification");
    expect(windowModeLabel("calendar")).toBe("Calendar days");
    expect(windowModeLabel("active")).toBe("Active days");
    expect(fmtUsd(null)).toBe("—");
    expect(fmtUsd(0.0042)).toBe("$0.0042");
    expect(fmtUsd(123.4)).toBe("$123.40");
    expect(fmtRatio(null)).toBe("—");
    expect(fmtRatio(1.5)).toBe("1.50×");
  });
});

describe("Dashboard v2 URL filters, facets, and routing", () => {
  test("round-trips 14d default, 180d, all-time, bucket_class, project_bucket, and window_mode", () => {
    const def = readFilters("", "/overview");
    expect(def.range).toBe(DEFAULT_DAYS);
    expect(def.window_mode).toBe("calendar");

    const parsed = readFilters(
      "?range=180&harness=claude-code&bucket_class=code_repo&project_bucket=agent-introspection&window_mode=active",
      "/overview",
    );
    expect(parsed.range).toBe(180);
    expect(presetFor(parsed)).toBe("Last 180 days");
    expect(parsed.bucket_class).toBe("code_repo");
    expect(parsed.project_bucket).toBe("agent-introspection");
    expect(parsed.window_mode).toBe("active");

    const qs = filterQuery(parsed);
    expect(qs.get("range")).toBe("180");
    expect(qs.get("bucket_class")).toBe("code_repo");
    expect(qs.get("project_bucket")).toBe("agent-introspection");
    expect(qs.get("window_mode")).toBe("active");

    const api = apiQuery(parsed);
    expect(api.get("project_bucket")).toBe("agent-introspection");
    expect(api.get("bucket_class")).toBe("code_repo");
    expect(api.get("window_mode")).toBe("active");

    const spaced = readFilters(
      "?project_bucket=My+Projekt+%C3%BC",
      "/overview",
    );
    expect(spaced.project_bucket).toBe("My Projekt ü");
    expect(filterQuery(spaced).get("project_bucket")).toBe("My Projekt ü");
    expect(apiQuery(spaced).get("project_bucket")).toBe("My Projekt ü");

    const allTime = readFilters("?range=all", "/cost");
    expect(allTime.range).toBe(ALL_TIME_DAYS);
    expect(presetFor(allTime)).toBe("All time");
    expect(filterQuery(allTime).get("range")).toBe("all");
  });

  test("restricts 180d and all-time presets to overview and cost and clamps non-rollup views to 90d", () => {
    expect([...LONG_RANGE_VIEWS].toSorted()).toEqual(["cost", "overview"]);
    expect(supportsLongRange("/")).toBe(true);
    expect(supportsLongRange("/overview")).toBe(true);
    expect(supportsLongRange("cost")).toBe(true);
    expect(supportsLongRange("/verification")).toBe(false);
    expect(supportsLongRange("tools")).toBe(false);
    expect(locationSupportsLongRange(readLocation("/overview", ""))).toBe(true);
    expect(locationSupportsLongRange(readLocation("/cost", ""))).toBe(true);
    expect(locationSupportsLongRange(readLocation("/verification", ""))).toBe(
      false,
    );

    expect(Object.keys(presetsForView("overview"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("cost"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("verification"))).not.toContain(
      "Last 180 days",
    );
    expect(Object.keys(presetsForView("verification"))).not.toContain(
      "All time",
    );

    // Preset ranges > 90d clamp to 90d on non-rollup views
    const clamped180 = readFilters("?range=180&harness=oh-my-pi", "/tools");
    expect(clamped180.range).toBe(MAX_STANDARD_RANGE_DAYS);
    expect(clamped180.harness).toBe("oh-my-pi");
    expect(readFilters("?range=all", "/verification").range).toBe(
      MAX_STANDARD_RANGE_DAYS,
    );

    // Custom ranges > 90d clamp start to 90d before end on non-rollup views
    const customLong = {
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-09-28T00:00:00.000Z",
      harness: "" as const,
    };
    const clampedCustom = clampFiltersForView(customLong, "verification");
    expect(clampedCustom.end).toBe("2026-09-28T00:00:00.000Z");
    expect(
      Date.parse(clampedCustom.end) - Date.parse(clampedCustom.start),
    ).toBe(MAX_STANDARD_RANGE_DAYS * 86_400_000);
    expect(clampFiltersForView(customLong, "overview")).toEqual(customLong);
    expect(clampFiltersForView(WEEK, "cost")).toEqual({
      ...WEEK,
      start: "2026-09-24T00:00:00.000Z",
      end: "2026-10-02T00:00:00.000Z",
    });
    const snapped = clampFiltersForView(WEEK, "overview");
    expect(clampFiltersForView(snapped, "overview")).toBe(snapped);
    expect(clampFiltersForView(snapped, "cost")).toBe(snapped);
  });

  test("matchingView rejects responses with different bucket, class, or window_mode", () => {
    const overviewLoc = readLocation("/overview", "");
    const baseFilters = {
      ...WEEK,
      bucket_class: "code_repo" as const,
      project_bucket: "repo-a",
      window_mode: "active" as const,
    };
    const response = {
      view: "overview",
      filters: baseFilters,
      queriedAt: "2026-10-01T00:00:00Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 1, sqlMs: 8 },
      asOf: null,
      data: {},
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
    } as ViewResponse;
    expect(matchingView(overviewLoc, response, baseFilters)).toBe(response);
    expect(
      matchingView(overviewLoc, response, {
        ...baseFilters,
        project_bucket: "repo-b",
      }),
    ).toBeNull();
    expect(
      matchingView(overviewLoc, response, {
        ...baseFilters,
        window_mode: "calendar",
      }),
    ).toBeNull();
  });

  test("fetchFacets parses valid payloads and degrades gracefully on failure", async () => {
    const valid: FacetsResponse = {
      queriedAt: "2026-10-01T00:00:00Z",
      buckets: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 42,
          active_days: 10,
          cost_usd: 12.5,
        },
      ],
      bucket_classes: [
        { bucket_class: "code_repo", buckets: 1, tasks: 42, cost_usd: 12.5 },
      ],
    };
    const loaded = await fetchFacets(
      0,
      new AbortController().signal,
      async () => valid,
    );
    expect(loaded).toEqual(valid);

    const fallback = await fetchFacets(
      0,
      new AbortController().signal,
      async () => {
        throw new Error("network down");
      },
    );
    expect(fallback).toEqual(EMPTY_FACETS);
  });

  test("readLocation defaults '/' to overview and maps all 4 stages and legacy routes", () => {
    expect(NAV_STAGES.map((stage) => stage.title)).toEqual([
      "Overview",
      "Themes",
      "Actions",
      "Reference",
    ]);
    const landing = readLocation("/", "");
    expect(landing.kind).toBe("view");
    if (landing.kind === "view") expect(landing.view.id).toBe("overview");
    expect(stageOfLocation(landing).id).toBe("overview");

    const verification = readLocation("/verification", "");
    expect(stageOfLocation(verification).id).toBe("themes");

    const cost = readLocation("/cost", "");
    expect(stageOfLocation(cost).id).toBe("themes");

    const actions = readLocation("/interventions", "");
    expect(stageOfLocation(actions).id).toBe("actions");

    const pipeline = readLocation("/pipeline", "");
    expect(stageOfLocation(pipeline).id).toBe("reference");

    const coverage = readLocation("/pipeline/coverage", "");
    expect(coverage.kind).toBe("view");
    expect(stageOfLocation(coverage).id).toBe("reference");

    const glossary = readLocation("/glossary", "");
    expect(stageOfLocation(glossary).id).toBe("reference");
  });
});
