import { describe, expect, test } from "bun:test";
import type {
  FacetsResponse,
  SessionResponse,
  ViewResponse,
} from "./contracts";
import {
  EMPTY_FACETS,
  fallbackView,
  fetchFacets,
  fetchRegistry,
  loadFacets,
  matchingSession,
  matchingView,
  registryUrl,
  requestUrl,
  visibleFailure,
} from "./app-data";
import {
  CLIENT_CACHE_MAX,
  CLIENT_CACHE_TTL_MS,
  readClientCache,
  writeClientCache,
  type CachedAppResponse,
} from "./app-data-cache";
import {
  ALL_TIME_DAYS,
  DEFAULT_DAYS,
  LONG_RANGE_VIEWS,
  MAX_STANDARD_RANGE_DAYS,
  apiQuery,
  clampFiltersForView,
  filterQuery,
  lastDays,
  parseReturnViewPath,
  presetFor,
  presetsForView,
  readFilters,
  readReturnViewPath,
  sessionQuery,
  supportsLongRange,
} from "./app-state";
import {
  allRow,
  bucketClassLabel,
  correctionKindLabel,
  effortLabel,
  errorCategoryLabel,
  fmtDecimal,
  fmtFlag,
  fmtMs,
  fmtProbabilityFlag,
  fmtRatio,
  fmtSeconds,
  fmtUsd,
  formatHarnesses,
  frictionTargetLabel,
  handoffIntentLabel,
  humanLabel,
  loadKindLabel,
  maybe,
  outcomeLabel,
  ppDelta,
  regimeLabel,
  serviceTierLabel,
  taskTypeLabel,
  TREND_STATE_LABELS,
  VERIFICATION_LABEL,
  verifyDepthLabel,
  windowModeLabel,
} from "./format";
import { NAV_STAGES, VIEWS, readLocation, stageOfLocation } from "./routes";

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
    expect(TREND_STATE_LABELS.worsening_emerging).toBe("Worsening (emerging)");
    expect(TREND_STATE_LABELS.insufficient_history).toBe(
      "Insufficient history",
    );
    expect(bucketClassLabel("code_repo")).toBe("Code repository");
    expect(bucketClassLabel("eval_sandbox")).toBe("Evaluation sandbox");
    expect(verifyDepthLabel("V_GREEN_FULL_GATE")).toBe("Full gate green");
    expect(verifyDepthLabel("V_NONE")).toBe("No verification");
    expect(windowModeLabel("calendar")).toBe("Calendar days");
    expect(windowModeLabel("active")).toBe("Active days");
    expect(effortLabel("xhigh")).toBe("Extra high");
    expect(effortLabel("")).toBe("Default");
    expect(regimeLabel("blind_unverified_edit")).toBe("Blind unverified edit");
    expect(outcomeLabel("corrected_frustrated")).toBe("Corrected (frustrated)");
    expect(frictionTargetLabel("environment_or_tooling")).toBe(
      "Environment or tooling",
    );
    expect(correctionKindLabel("ignored_instruction")).toBe(
      "Ignored instruction",
    );
    expect(handoffIntentLabel("redirect_fix")).toBe("Redirect or fix");
    expect(taskTypeLabel("bugfix")).toBe("Bug fix");
    expect(fmtDecimal(null)).toBe("—");
    expect(fmtDecimal(1.5)).toBe("1.50");
    expect(fmtFlag(null)).toBe("—");
    expect(fmtFlag(1)).toBe("Yes");
    expect(fmtFlag(0)).toBe("No");
    expect(fmtProbabilityFlag(null)).toBe("—");
    expect(fmtProbabilityFlag(0.72)).toBe("Yes (72%)");
    expect(fmtProbabilityFlag(0.5)).toBe("Yes (50%)");
    expect(fmtProbabilityFlag(0.24)).toBe("No");
    expect(allRow([{ harness: "claude-code" }, { harness: "", x: 1 }])).toEqual(
      { harness: "", x: 1 },
    );
    expect(fmtUsd(null)).toBe("—");
    expect(fmtUsd(0.0042)).toBe("$0.0042");
    expect(fmtUsd(123.4)).toBe("$123.40");
    expect(fmtRatio(null)).toBe("—");
    expect(fmtRatio(1.5)).toBe("1.50×");
    expect(errorCategoryLabel("permission_sandbox")).toBe(
      "Permission or sandbox",
    );
    expect(errorCategoryLabel("timeout_oom")).toBe("Timeout or out of memory");
    expect(loadKindLabel("hook_context")).toBe("Hook context");
    expect(loadKindLabel("agents_doc")).toBe("AGENTS.md read");
    expect(serviceTierLabel("priority")).toBe("Priority");
    expect(humanLabel("policy_blocked")).toBe("Policy blocked");
    expect(humanLabel("AutomatedReviewer")).toBe("Automated reviewer");
    expect(fmtMs(null)).toBe("—");
    expect(fmtMs(420)).toBe("420 ms");
    expect(fmtMs(1500)).toBe("1.5 s");
    expect(formatHarnesses("claude-code, oh-my-pi")).toBe("Claude Code, omp");
  });
});

describe("Dashboard v2 URL filters, facets, and routing", () => {
  test("round-trips activity categories, include_unattributed, and legacy all_attributed normalization", () => {
    const def = readFilters("", "/overview");
    expect(def.range).toBe(DEFAULT_DAYS);
    expect(def.window_mode).toBe("calendar");
    expect(def.bucket_class).toBe("code_generation");
    expect(def.include_unattributed).toBe(false);
    expect(filterQuery(def).has("include_unattributed")).toBe(false);
    expect(apiQuery(def).has("include_unattributed")).toBe(false);

    const prose = readFilters(
      "?bucket_class=prose_generation&include_unattributed=1",
      "/overview",
    );
    expect(prose.bucket_class).toBe("prose_generation");
    expect(prose.include_unattributed).toBe(true);
    expect(filterQuery(prose).get("bucket_class")).toBe("prose_generation");
    expect(filterQuery(prose).get("include_unattributed")).toBe("1");
    expect(apiQuery(prose).get("bucket_class")).toBe("prose_generation");
    expect(apiQuery(prose).get("include_unattributed")).toBe("1");

    const sandbox = readFilters(
      "?bucket_class=sandbox_automation&include_unattributed=0",
      "/overview",
    );
    expect(sandbox.bucket_class).toBe("sandbox_automation");
    expect(sandbox.include_unattributed).toBe(false);

    const allClasses = readFilters("?bucket_class=all", "/overview");
    expect(allClasses.bucket_class).toBe("all");
    expect(allClasses.include_unattributed).toBe(false);
    expect(filterQuery(allClasses).get("bucket_class")).toBe("all");
    expect(apiQuery(allClasses).get("bucket_class")).toBe("all");

    const allAttributed = readFilters(
      "?bucket_class=all_attributed",
      "/overview",
    );
    expect(allAttributed.bucket_class).toBe("all");
    expect(allAttributed.include_unattributed).toBe(false);
    expect(filterQuery(allAttributed).get("bucket_class")).toBe("all");
    expect(apiQuery(allAttributed).get("bucket_class")).toBe("all");

    expect(bucketClassLabel("code_generation")).toBe("Code generation");
    expect(bucketClassLabel("prose_generation")).toBe("Prose generation");
    expect(bucketClassLabel("sandbox_automation")).toBe("Sandbox & automation");
    expect(bucketClassLabel("all_attributed")).toBe("All attributed");
    expect(bucketClassLabel("all")).toBe("All categories");
  });

  test("round-trips 180d, all-time, fine-grained bucket_class, project_bucket, and window_mode", () => {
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

  test("enables 180d and all-time presets across all 9 analytical views and clamps pipeline to 90d", () => {
    expect([...LONG_RANGE_VIEWS].toSorted()).toEqual([
      "context",
      "cost",
      "friction",
      "instruction",
      "models",
      "overview",
      "safety",
      "tools",
      "verification",
    ]);
    for (const path of [
      "/",
      "/overview",
      "/verification",
      "/instruction",
      "/tools",
      "/models",
      "/context",
      "/friction",
      "/cost",
      "/safety",
    ]) {
      expect(supportsLongRange(path)).toBe(true);
    }
    expect(supportsLongRange("/pipeline")).toBe(false);
    expect(supportsLongRange("/pipeline/coverage")).toBe(false);
    expect(supportsLongRange("/glossary")).toBe(false);

    expect(Object.keys(presetsForView("overview"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("verification"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("instruction"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("cost"))).toEqual(
      expect.arrayContaining(["Last 180 days", "All time"]),
    );
    expect(Object.keys(presetsForView("pipeline"))).not.toContain(
      "Last 180 days",
    );
    expect(Object.keys(presetsForView("pipeline"))).not.toContain("All time");

    // Preset ranges > 90d clamp to 90d on non-analytical views (pipeline)
    const clamped180 = readFilters("?range=180&harness=oh-my-pi", "/pipeline");
    expect(clamped180.range).toBe(MAX_STANDARD_RANGE_DAYS);
    expect(clamped180.harness).toBe("oh-my-pi");
    expect(readFilters("?range=all", "/pipeline").range).toBe(
      MAX_STANDARD_RANGE_DAYS,
    );
    expect(readFilters("?range=180", "/verification").range).toBe(180);
    expect(readFilters("?range=all", "/tools").range).toBe(ALL_TIME_DAYS);

    // Custom ranges > 90d clamp start to 90d before end on pipeline
    const customLong = {
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-09-28T00:00:00.000Z",
      harness: "" as const,
    };
    const clampedCustom = clampFiltersForView(customLong, "pipeline");
    expect(clampedCustom.end).toBe("2026-09-28T00:00:00.000Z");
    expect(
      Date.parse(clampedCustom.end) - Date.parse(clampedCustom.start),
    ).toBe(MAX_STANDARD_RANGE_DAYS * 86_400_000);
    expect(clampFiltersForView(customLong, "overview")).toEqual(customLong);
    expect(clampFiltersForView(customLong, "verification")).toEqual(customLong);
    expect(clampFiltersForView(WEEK, "cost")).toEqual({
      ...WEEK,
      start: "2026-09-24T00:00:00.000Z",
      end: "2026-10-02T00:00:00.000Z",
    });
    const snapped = clampFiltersForView(WEEK, "overview");
    expect(clampFiltersForView(snapped, "overview")).toBe(snapped);
    expect(clampFiltersForView(snapped, "cost")).toBe(snapped);
    expect(clampFiltersForView(snapped, "instruction")).toBe(snapped);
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
    expect(
      matchingView(overviewLoc, response, {
        ...baseFilters,
        include_unattributed: true,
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
          total_tokens: 1_250_000,
        },
      ],
      bucket_classes: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          tasks: 42,
          total_tokens: 1_250_000,
        },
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

  test("readLocation defaults '/' to overview and maps all 3 stages, 8 themes, and retired routes", () => {
    expect(NAV_STAGES.map((stage) => stage.title)).toEqual([
      "Overview",
      "Themes",
      "Health",
    ]);
    const themeStage = NAV_STAGES.find((stage) => stage.id === "themes")!;
    expect(themeStage.views).toEqual([
      "verification",
      "instruction",
      "tools",
      "models",
      "context",
      "friction",
      "cost",
      "safety",
    ]);
    const titleById = new Map(VIEWS.map((view) => [view.id, view.title]));
    expect(themeStage.views.map((id) => titleById.get(id))).toEqual([
      "Verification",
      "Instruction",
      "Tools",
      "Models",
      "Context",
      "Friction",
      "Cost",
      "Safety",
    ]);

    const landing = readLocation("/", "");
    expect(landing.kind).toBe("view");
    if (landing.kind === "view") expect(landing.view.id).toBe("overview");
    expect(stageOfLocation(landing).id).toBe("overview");

    for (const id of themeStage.views) {
      const target = readLocation(`/${id}`, "");
      expect(target.kind).toBe("view");
      expect(stageOfLocation(target).id).toBe("themes");
    }

    for (const retired of [
      "/cache",
      "/effort",
      "/guardrails",
      "/intent",
      "/provider",
      "/recurrence",
      "/interventions",
    ]) {
      expect(readLocation(retired, "").kind).toBe("unknown");
    }

    const pipeline = readLocation("/pipeline", "");
    expect(stageOfLocation(pipeline).id).toBe("health");
    if (pipeline.kind === "view") {
      expect(pipeline.view.navTitle).toBe("Overview");
    }

    const coverage = readLocation("/pipeline/coverage", "");
    expect(coverage.kind).toBe("view");
    expect(stageOfLocation(coverage).id).toBe("health");

    const glossary = readLocation("/glossary", "");
    expect(stageOfLocation(glossary).id).toBe("overview");
  });

  test("preserves >90d analytical ranges across Glossary and Session while clamping Pipeline and Coverage", () => {
    const long180 = { ...lastDays(180), harness: "" as const, range: 180 };
    const allTime = {
      ...lastDays(ALL_TIME_DAYS),
      harness: "" as const,
      range: ALL_TIME_DAYS,
    };
    expect(clampFiltersForView(long180, "glossary").range).toBe(180);
    expect(clampFiltersForView(allTime, "glossary").range).toBe(ALL_TIME_DAYS);
    expect(clampFiltersForView(long180, "session").range).toBe(180);
    expect(clampFiltersForView(allTime, "session").range).toBe(ALL_TIME_DAYS);
    expect(readFilters("?range=180", "/glossary").range).toBe(180);
    expect(
      readFilters("?range=all&harness=claude-code&session=s1", "/session")
        .range,
    ).toBe(ALL_TIME_DAYS);
    expect(clampFiltersForView(long180, "pipeline").range).toBe(
      MAX_STANDARD_RANGE_DAYS,
    );
    expect(clampFiltersForView(allTime, "pipeline/coverage").range).toBe(
      MAX_STANDARD_RANGE_DAYS,
    );
  });

  test("sessionQuery carries validated internal return paths and rejects external or unsafe values", () => {
    const query = sessionQuery(
      { ...WEEK, range: 180, harness: "oh-my-pi", project_bucket: "repo-a" },
      "claude-code",
      "s1",
      "cost",
    );
    expect(query.get("from")).toBe("/cost");
    expect(query.get("filter_harness")).toBe("oh-my-pi");
    expect(query.get("range")).toBe("180");
    expect(readReturnViewPath(`?${query}`)).toBe("cost");
    expect(parseReturnViewPath("/pipeline/coverage")).toBe("pipeline/coverage");
    expect(parseReturnViewPath("/verification")).toBe("verification");
    expect(parseReturnViewPath("https://evil.example/cost")).toBeNull();
    expect(parseReturnViewPath("//evil.example/cost")).toBeNull();
    expect(parseReturnViewPath("/cost?inject=1")).toBeNull();
    expect(parseReturnViewPath("/unknown-view")).toBeNull();
  });

  test("loadFacets preserves last successful facets and reports error on transient failure", async () => {
    const previous: FacetsResponse = {
      queriedAt: "2026-10-01T00:00:00Z",
      buckets: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 42,
          active_days: 10,
          total_tokens: 1_250_000,
        },
      ],
      bucket_classes: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          tasks: 42,
          total_tokens: 1_250_000,
        },
      ],
    };
    const result = await loadFacets(
      1,
      new AbortController().signal,
      previous,
      async () => {
        throw new Error("timeout");
      },
    );
    expect(result.facets).toEqual(previous);
    expect(result.error).toContain("Project options could not be refreshed");
  });

  test("requestUrl appends refresh=1 on explicit refresh and fallbackView stays strictly scope-locked", () => {
    const pipeLoc = readLocation("/pipeline", "");
    expect(requestUrl(pipeLoc, WEEK, false)).not.toContain("refresh=1");
    expect(requestUrl(pipeLoc, WEEK, true)).toContain("refresh=1");

    const response = {
      view: "pipeline",
      filters: WEEK,
      queriedAt: "2026-10-01T00:00:00Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 1, sqlMs: 8 },
      asOf: null,
      data: {},
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
    } as ViewResponse;
    expect(fallbackView(pipeLoc, response, WEEK, "timeout")).toBe(response);
    expect(
      fallbackView(
        pipeLoc,
        response,
        { ...WEEK, harness: "claude-code" },
        "timeout",
      ),
    ).toBeNull();
  });

  test("requestUrl skips /api/session for empty params or unknown harness", () => {
    expect(requestUrl(readLocation("/session", ""), WEEK)).toBeNull();
    expect(
      requestUrl(readLocation("/session", "?harness=claude-code"), WEEK),
    ).toBeNull();
    expect(
      requestUrl(
        readLocation("/session", "?harness=unknown-harness&session=abc"),
        WEEK,
      ),
    ).toBeNull();
    expect(
      requestUrl(
        readLocation("/session", "?harness=claude-code&session=abc"),
        WEEK,
      ),
    ).toBe("/api/session?harness=claude-code&session=abc");
  });

  test("ppDelta computes consistent 1-decimal percentage-point differences and VERIFICATION_LABEL covers lint/format/test", () => {
    expect(ppDelta(16.24, 7.49)).toBeCloseTo(8.7, 5);
    expect(ppDelta(2.06, 24.84)).toBeCloseTo(-22.7, 5);
    expect(ppDelta(null, 5)).toBeNull();
    expect(VERIFICATION_LABEL["lint"]).toBe("Lint");
    expect(VERIFICATION_LABEL["format"]).toBe("Format");
    expect(VERIFICATION_LABEL["test"]).toBe("Tests");
  });

  test("round-trips Safety hygiene=interactive while omitting default all from URLs", () => {
    const def = readFilters("", "/safety");
    expect(def.hygiene).toBeUndefined();
    expect(filterQuery(def).has("hygiene")).toBe(false);
    expect(apiQuery(def).has("hygiene")).toBe(false);

    const explicitAll = readFilters("?hygiene=all", "/safety");
    expect(explicitAll.hygiene).toBeUndefined();
    expect(filterQuery({ ...WEEK, hygiene: "all" }).has("hygiene")).toBe(false);
    expect(apiQuery({ ...WEEK, hygiene: "all" }).has("hygiene")).toBe(false);

    const interactive = readFilters("?hygiene=interactive", "/safety");
    expect(interactive.hygiene).toBe("interactive");
    expect(filterQuery(interactive).get("hygiene")).toBe("interactive");
    expect(apiQuery(interactive).get("hygiene")).toBe("interactive");
  });

  test("C2: snaps pipeline presets, keeps custom pipeline bounds, strips bucket params on pipeline URLs, and shares client cache", () => {
    const snapped30 = clampFiltersForView(
      {
        start: "2026-09-01T12:34:56.000Z",
        end: "2026-10-01T12:34:56.000Z",
        harness: "",
        range: 30,
      },
      "pipeline",
    );
    expect(snapped30.start).toBe("2026-09-01T00:00:00.000Z");
    expect(snapped30.end).toBe("2026-10-02T00:00:00.000Z");

    const snapped1 = clampFiltersForView(
      {
        start: "2026-09-30T12:34:56.789Z",
        end: "2026-10-01T12:34:56.789Z",
        harness: "",
        range: 1,
      },
      "pipeline",
    );
    expect(snapped1.start).toBe("2026-09-30T12:30:00.000Z");
    expect(snapped1.end).toBe("2026-10-01T12:30:00.000Z");

    const customPipe = clampFiltersForView(
      {
        start: "2026-09-25T12:34:56.000Z",
        end: "2026-10-01T12:34:56.000Z",
        harness: "",
      },
      "pipeline",
    );
    expect(customPipe.start).toBe("2026-09-25T12:34:56.000Z");
    expect(customPipe.end).toBe("2026-10-01T12:34:56.000Z");

    const pipeLoc = readLocation("/pipeline", "");
    const covLoc = readLocation("/pipeline/coverage", "");
    const urlA = requestUrl(pipeLoc, {
      ...WEEK,
      project_bucket: "repo-a",
      bucket_class: "code_repo",
      include_unattributed: true,
      window_mode: "active",
      hygiene: "interactive",
    });
    const urlB = requestUrl(covLoc, {
      ...WEEK,
      project_bucket: "repo-b",
      bucket_class: "all",
    });
    expect(urlA).toBe(urlB);
    expect(urlA).not.toContain("project_bucket");
    expect(urlA).not.toContain("bucket_class");
    expect(urlA).not.toContain("window_mode");
    expect(urlA).not.toContain("hygiene");

    const pipeResp = {
      view: "pipeline",
      filters: { ...WEEK, project_bucket: "repo-a", bucket_class: "code_repo" },
      queriedAt: "2026-10-01T00:00:00Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 1, sqlMs: 8 },
      asOf: null,
      data: {},
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
    } as ViewResponse;
    expect(
      matchingView(covLoc, pipeResp, {
        ...WEEK,
        project_bucket: "repo-b",
        bucket_class: "all",
      }),
    ).toBe(pipeResp);
    expect(
      matchingView(pipeLoc, pipeResp, { ...WEEK, harness: "claude-code" }),
    ).toBeNull();

    const cache = new Map<string, CachedAppResponse>();
    writeClientCache(cache, "k0", pipeResp, 1_000);
    expect(readClientCache(cache, "k0", 1_000 + CLIENT_CACHE_TTL_MS)).toBe(
      pipeResp,
    );
    expect(
      readClientCache(cache, "k0", 1_000 + CLIENT_CACHE_TTL_MS + 1),
    ).toBeNull();
    for (let i = 0; i <= CLIENT_CACHE_MAX; i += 1) {
      writeClientCache(cache, `k${i}`, pipeResp, 2_000 + i);
    }
    expect(cache.size).toBe(CLIENT_CACHE_MAX);
    expect(readClientCache(cache, "k0", 3_000)).toBeNull();
    expect(readClientCache(cache, `k${CLIENT_CACHE_MAX}`, 3_000)).toBe(
      pipeResp,
    );
  });
});
