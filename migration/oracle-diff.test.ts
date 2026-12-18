/**
 * Unit tests for `compare.ts` and self-parity smoke verification of `oracle-diff.ts`
 * (running the built Node >=18 CLI bundle against itself across isolated sandbox worlds).
 */

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildCliBundle } from "../packages/cli/build";
import { compareJson } from "./compare";
import { parseCommandSpec, runDifferentialSuite } from "./oracle-diff";

const REPO_ROOT = resolve(import.meta.dir, "..");
const CLI_BUNDLE = join(REPO_ROOT, "dist", "agent-introspection.mjs");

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

describe("oracle-diff CLI harness self-parity", () => {
  test("Node CLI bundle matches itself across all 12 offline CLI scenarios", async () => {
    if (!existsSync(CLI_BUNDLE)) {
      await buildCliBundle({ repoRoot: REPO_ROOT });
    }
    const spec = parseCommandSpec(`node ${CLI_BUNDLE}`);
    const report = runDifferentialSuite({
      oracle: spec,
      candidate: spec,
    });
    expect(report.failedCount, JSON.stringify(report.scenarios, null, 2)).toBe(
      0,
    );
    expect(report.passed).toBe(true);
    expect(report.total).toBe(12);
  }, 60_000);
});
