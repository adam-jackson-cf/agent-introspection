import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { Row } from "../../contracts";
import { buildModelCallRows, compareModelCalls } from "./usage";

const latencyArb = fc.oneof(
  fc.constantFrom(null, undefined, "", 0, -1),
  fc.double({ min: 0.001, max: 9_000, noNaN: true }),
);
const modelCallArb = fc.record({
  outcome: fc.constantFrom("succeeded", "failed", "cancelled", ""),
  error_class: fc.constantFrom("", "rate_limit", "timeout"),
  n: fc.nat({ max: 5_000 }),
  ttft_p50: latencyArb,
  p50: latencyArb,
});
const columnArb = fc.constantFrom(
  { key: "ttft_p50", field: "ttftP50" } as const,
  { key: "p50", field: "p50" } as const,
);

function assertUnmeasuredLast(
  calls: Row[],
  { key, field }: { key: "ttft_p50" | "p50"; field: "ttftP50" | "p50" },
  mult: number,
): void {
  const values = buildModelCallRows(calls)
    .toSorted((a, b) => compareModelCalls(a, b, key, mult))
    .map((row) => row[field]);
  const measured = values.filter((value) => value !== null);
  expect(values.slice(0, measured.length)).toEqual(measured);
  expect(measured.every((value) => value > 0)).toBe(true);
  expect(measured).toEqual(measured.toSorted((a, b) => mult * (a - b)));
}

describe("model call latency sorting", () => {
  test("unmeasured latencies are null and sort last in both directions", () => {
    fc.assert(
      fc.property(
        fc.array(modelCallArb, { maxLength: 12 }),
        columnArb,
        fc.constantFrom(1, -1),
        assertUnmeasuredLast,
      ),
      { seed: 20270101, numRuns: 200 },
    );
  });
});
