import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { filterQuery, PRESETS, readFilters } from "../../app-state";
import {
  ACTIVITY_CATEGORIES,
  BUCKET_CLASSES,
  HARNESSES,
  WINDOW_MODES,
  type BucketClassFilter,
  type Filters,
  type Row,
} from "../../contracts";
import { fmtCount, fmtPct, fmtTokens, maybe, num } from "../../format";
import { buildDailyRateRows } from "./model";

const SEED = 20261216;
const RUNS = 100;

const maybeCountArb = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.constant(0),
  fc.integer({ min: 1, max: 100_000 }),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
);

const dailyRowArb: fc.Arbitrary<Row> = fc.record({
  day: fc.constantFrom("2026-12-01", "2026-12-02", "2026-12-03"),
  explicit_outcome_calls: maybeCountArb,
  tool_calls: maybeCountArb,
  edited_source_tasks: maybeCountArb,
  assistant_correction_den: maybeCountArb,
  corrected_next_den: maybeCountArb,
  assistant_correction_rate: fc.oneof(
    fc.constant(undefined),
    fc.constant(null),
    fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  ),
  correction_rate: fc.oneof(
    fc.constant(null),
    fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  ),
});

const bucketClassArb: fc.Arbitrary<BucketClassFilter> = fc.constantFrom(
  ...ACTIVITY_CATEGORIES,
  ...BUCKET_CLASSES,
  "all",
);

const projectBucketArb = fc.option(
  fc.string({
    unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-_."),
    minLength: 1,
    maxLength: 24,
  }),
  { nil: undefined },
);

const validRangeFiltersArb: fc.Arbitrary<Filters> = fc.record({
  start: fc.constant("2026-12-01T00:00:00.000Z"),
  end: fc.constant("2026-12-15T00:00:00.000Z"),
  range: fc.constantFrom(...Object.values(PRESETS)),
  harness: fc.constantFrom("", ...HARNESSES),
  bucket_class: bucketClassArb,
  include_unattributed: fc.boolean(),
  window_mode: fc.constantFrom(...WINDOW_MODES),
  project_bucket: projectBucketArb,
  hygiene: fc.constantFrom(undefined, "interactive" as const),
});

const customUtcWindowArb = fc
  .tuple(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 30 }))
  .map(([startDay, span]) => {
    const startMs = Date.UTC(2026, 9, startDay);
    const endMs = startMs + span * 86_400_000;
    return {
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
    };
  });

const validCustomFiltersArb: fc.Arbitrary<Filters> = fc
  .tuple(customUtcWindowArb, validRangeFiltersArb)
  .map(([win, base]) => ({
    ...base,
    start: win.start,
    end: win.end,
    range: undefined,
  }));

const edgeNumberArb = fc.oneof(
  fc.constant(null),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.constant(-0),
  fc.constant(0),
  fc.double({ min: -1e12, max: 1e12 }),
  fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
);

const edgeUnknownArb = fc.oneof(
  edgeNumberArb,
  fc.constant(undefined),
  fc.constant(""),
  fc.constant("   "),
  fc.constant("NaN"),
  fc.constant("Infinity"),
  fc.string({ maxLength: 16 }),
);

const assertCleanFormatted = (text: string): void => {
  expect(text).not.toContain("NaN");
  expect(text).not.toContain("Infinity");
  expect(text).not.toContain("∞");
};

describe("dashboard overview model, filter state, and formatting properties", () => {
  test("buildDailyRateRows never produces NaN/Infinity and preserves explicit 0 outcome calls", () => {
    fc.assert(
      fc.property(
        fc.array(dailyRowArb, { minLength: 1, maxLength: 12 }),
        (rows) => {
          const built = buildDailyRateRows(rows);
          expect(built).toHaveLength(rows.length);
          for (let i = 0; i < rows.length; i += 1) {
            const src = rows[i]!;
            const out = built[i]!;
            for (const key of [
              "failure_rate_n",
              "verify_rate_n",
              "assistant_correction_rate_n",
              "correction_rate_n",
            ]) {
              const val = out[key];
              expect(typeof val).toBe("number");
              expect(Number.isFinite(val as number)).toBe(true);
            }
            if (src["explicit_outcome_calls"] === 0) {
              expect(out["failure_rate_n"]).toBe(0);
            }
          }
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  test("app-state filterQuery -> readFilters round-trip preserves all scope fields", () => {
    fc.assert(
      fc.property(
        fc.oneof(validRangeFiltersArb, validCustomFiltersArb),
        (filters) => {
          const qs = `?${filterQuery(filters).toString()}`;
          const parsed = readFilters(qs, "/overview");
          expect(parsed.harness).toBe(filters.harness);
          expect(parsed.bucket_class).toBe(filters.bucket_class);
          expect(parsed.include_unattributed).toBe(
            filters.include_unattributed,
          );
          expect(parsed.window_mode).toBe(filters.window_mode);
          expect(parsed.project_bucket).toBe(filters.project_bucket);
          expect(parsed.hygiene).toBe(filters.hygiene);
          if (filters.range !== undefined) {
            expect(parsed.range).toBe(filters.range);
          } else {
            expect(parsed.start).toBe(filters.start);
            expect(parsed.end).toBe(filters.end);
          }
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  test("format helpers never emit NaN/Infinity or throw on edge values", () => {
    fc.assert(
      fc.property(edgeNumberArb, edgeUnknownArb, (val, raw) => {
        assertCleanFormatted(fmtPct(val));
        assertCleanFormatted(fmtTokens(val));
        assertCleanFormatted(fmtCount(val));
        const m = maybe(raw);
        expect(m === null || Number.isFinite(m)).toBe(true);
        const n = num(raw);
        expect(Number.isFinite(n)).toBe(true);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});
