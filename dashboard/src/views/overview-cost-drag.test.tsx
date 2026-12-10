import { describe, expect, test } from "bun:test";
import type { Row } from "../contracts";
import { buildWorkSlices } from "./overview-cost-drag";

describe("overview-cost-drag buildWorkSlices", () => {
  test("preserves disappearing prior-only categories in the prior share denominator", () => {
    const rows: Row[] = [
      {
        task_type: "feature",
        tasks: 25,
        total_tokens: 1_000_000,
        duration_seconds: 100,
        tokens_per_task: 40_000,
        seconds_per_task: 4,
        top_project: "repo-a",
        prior_tasks: 10,
        prior_tokens: 100_000,
        prior_duration_seconds: 10,
      },
      {
        task_type: "docs",
        tasks: 0,
        total_tokens: 0,
        duration_seconds: 0,
        tokens_per_task: null,
        seconds_per_task: null,
        top_project: "",
        prior_tasks: 90,
        prior_tokens: 900_000,
        prior_duration_seconds: 90,
      },
    ];
    const { slices } = buildWorkSlices(rows, "tokens", "all");
    expect(slices).toHaveLength(1);
    expect(slices[0]!.key).toBe("feature");
    expect(slices[0]!.sharePct).toBeCloseTo(100, 1);
    expect(slices[0]!.priorSharePct).toBeCloseTo(10, 1);
    expect(slices[0]!.trend.kind).toBe("rising");
  });
});
