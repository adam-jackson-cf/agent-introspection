import { describe, expect, test } from "bun:test";
import type { SessionResponse } from "./contracts";
import {
  fetchRegistry,
  matchingSession,
  registryUrl,
  visibleFailure,
} from "./app-data";
import {
  apiQuery,
  filterQuery,
  lastDays,
  presetFor,
  readFilters,
  sessionQuery,
} from "./app-state";
import { fmtSeconds, maybe } from "./format";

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
});
