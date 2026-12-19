import { describe, expect, test } from "bun:test";
import { compareJson } from "./compare";

describe("compareJson structural comparator", () => {
  test("respects float epsilon while enforcing exact integer equality", () => {
    expect(compareJson({ x: 0.1428571 }, { x: 0.1428572 }).matched).toBe(true);
    expect(compareJson({ n: 10 }, { n: 11 }).matched).toBe(false);
  });

  test("tracks explicit known drifts separately from regressions", () => {
    const res = compareJson(
      { a: 1, b: "old" },
      { a: 1, b: "new" },
      {
        suite: "demo",
        knownDrifts: [
          {
            id: "DRIFT-001",
            suite: "demo",
            path: "$.b",
            reason: "documented intentional difference",
          },
        ],
      },
    );
    expect(res.matched).toBe(true);
    expect(res.diffs).toHaveLength(0);
    expect(res.allowedDrifts).toHaveLength(1);
    expect(res.allowedDrifts[0]?.allowedBy).toBe("DRIFT-001");
  });

  test("reports missing, extra, and length diffs with exact JSON paths", () => {
    const res = compareJson({ a: [1, 2], b: true }, { a: [1], c: false });
    expect(res.matched).toBe(false);
    const paths = res.diffs.map((d) => `${d.path}:${d.kind}`);
    expect(paths).toEqual(["$.a:length", "$.b:missing", "$.c:extra"]);
  });
});
