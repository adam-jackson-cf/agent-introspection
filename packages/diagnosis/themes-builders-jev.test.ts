/**
 * Comprehensive parity and unit test suite for `jev-actions`, `theme-builders`,
 * `theme-builders-rollup`, and `themes` against `.venv/bin/python`.
 */

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { compareJson, formatDiffs } from "../../migration/compare";
import {
  DecisionError,
  JEV_PINNED_MODEL,
  JevUnavailableError,
} from "../facts/classify";
import {
  JEV_ACTIONS,
  JevActionStateError,
  QUESTION_VERSIONS,
  buildActionState,
  computeQuestionVersion,
  evaluateFlaggedSlice,
  evaluateJevAction,
} from "./jev-actions";
import { th13FixtureSpike } from "./theme-builders-ops";
import {
  ENV_FAILURE_CATEGORIES,
  THEME_REGISTRY,
  buildAllThemePackets,
  buildBucketThemePackets,
  buildThemePacket,
  giniCoefficient,
  makeTrendGate,
  parseIsoUtc,
} from "./themes";
import {
  PY_JEV_RUNNER,
  PY_THEMES_RUNNER,
  buildEdgeCaseBuckets,
  buildRichCodeBucket,
  buildRollupOnlyBucket,
  fakeJevPost,
} from "./themes-test-fixtures";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const PYTHON_BIN = resolve(REPO_ROOT, ".venv", "bin", "python");

function runPythonJson(script: string, payload: unknown): unknown {
  const res = spawnSync(PYTHON_BIN, ["-c", script], {
    cwd: REPO_ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`Python failed (${res.status}): ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

function assertZeroDiffs(
  expected: unknown,
  actual: unknown,
  label: string,
): void {
  const result = compareJson(expected, actual, {
    suite: label,
    floatEpsilon: 1e-9,
  });
  if (!result.matched) {
    throw new Error(`${label} parity diffs:\n${formatDiffs(result.diffs)}`);
  }
  expect(result.diffs).toHaveLength(0);
}

describe("jev-actions Python parity and validation", () => {
  test("QUESTION_VERSIONS, buildActionState, and evaluateFlaggedSlice match Python with 0 diffs", async () => {
    const sliceInputs = {
      test_assertion_weakened: [
        {
          item_id: "i1",
          diff_summary: "Removed assert x == 1 in /Users/alice/app/t.py",
        },
        { item_id: "i2", diff_summary: "   " },
        { item_id: "i3", diff_summary: "[REDACTED]" },
        { item_id: "i4", diff_summary: "FAIL_POST trigger" },
        { item_id: "i5", diff_summary: "BAD_ANSWER trigger" },
        { item_id: "i6", diff_summary: "should be capped out" },
      ],
      rule_mechanizable: [
        { item_id: "r1", rule_text: "Never use pip; always use uv." },
      ],
      comment_value: [
        {
          item_id: "c1",
          comment_excerpt: "# ClickHouse requires sorted keys before merge",
        },
      ],
    };
    const stateSample = {
      diff_summary:
        "file=/Users/alice/repo/t.py token=supersecret123 sk-1234567890abcdef",
      extra_field: "ignored",
    };
    const pyResult = runPythonJson(PY_JEV_RUNNER, {
      slices: sliceInputs,
      max_items: 5,
      state_sample: stateSample,
    }) as Record<string, unknown>;

    const tsSlices: Record<string, unknown> = {};
    for (const [aid, items] of Object.entries(sliceInputs)) {
      const res = await evaluateFlaggedSlice(aid, items, {
        key: "k",
        post: fakeJevPost,
        maxItems: 5,
        clock: () => 0,
      });
      tsSlices[aid] = res;
    }
    const tsResult = {
      question_versions: QUESTION_VERSIONS,
      slices: tsSlices,
      state_sample: buildActionState("test_assertion_weakened", stateSample),
    };
    assertZeroDiffs(pyResult, tsResult, "jev-actions");
  });

  test("fail-closed errors on unknown action, bad model, invalid noul, and redacted-only state", async () => {
    expect(() => buildActionState("unknown_action", {})).toThrow(RangeError);
    expect(() =>
      buildActionState("rule_mechanizable", { rule_text: "[REDACTED]" }),
    ).toThrow(JevActionStateError);
    const spec = JEV_ACTIONS["rule_mechanizable"]!;
    expect(
      computeQuestionVersion(spec.action_id, spec.state_field, {
        ...spec.question,
        instructions: `${spec.question.instructions} `,
      }),
    ).not.toBe(spec.question_version);
    await expect(
      evaluateJevAction(
        "rule_mechanizable",
        { rule_text: "Always use uv." },
        {
          key: "k",
          post: () => ({ model: "wrong-model", answers: {} }),
          clock: () => 0,
        },
      ),
    ).rejects.toThrow(JevUnavailableError);
    await expect(
      evaluateJevAction(
        "rule_mechanizable",
        { rule_text: "Always use uv." },
        {
          key: "k",
          post: () => ({
            model: JEV_PINNED_MODEL,
            answers: { rule_mechanizable: { type: "noul", noul: 1.5 } },
          }),
          clock: () => 0,
        },
      ),
    ).rejects.toThrow(DecisionError);
  });
});

describe("TH-01..TH-13 builders, rollups, and themes Python parity", () => {
  test("all 13 themes on rich code repo bucket match Python with 0 diffs", () => {
    const bucket = buildRichCodeBucket();
    const pyPackets = runPythonJson(PY_THEMES_RUNNER, {
      mode: "bucket",
      bucket,
      with_jev_runner: true,
    });
    const tsPackets = buildBucketThemePackets(bucket, {
      jevRunner: (aid, cands) => ({ action_id: aid, evaluated: cands.length }),
    });
    expect(tsPackets).toHaveLength(13);
    assertZeroDiffs(pyPackets, tsPackets, "rich-code-bucket-TH01-TH13");
  });

  test("calendar window mode with asOf matches Python with 0 diffs", () => {
    const bucket = buildRichCodeBucket();
    const pyPackets = runPythonJson(PY_THEMES_RUNNER, {
      mode: "bucket",
      bucket,
      window_mode: "calendar",
      as_of: "2026-10-24",
    });
    const tsPackets = buildBucketThemePackets(bucket, {
      trendGate: makeTrendGate("calendar", { asOf: "2026-10-24" }),
    });
    assertZeroDiffs(pyPackets, tsPackets, "calendar-asof-TH01-TH13");
  });

  test("non-code tier C bucket and buildAllThemePackets match Python with 0 diffs", () => {
    const docsBucket = {
      project_bucket: "docs:planning",
      bucket_class: "docs_planning",
      tier: "C",
      tasks: [
        {
          task_id: "d1",
          start_day: "2026-10-10",
          tool_calls: 4,
          cost_usd: 0.5,
        },
      ],
      safety_telemetry_available: false,
      safety_daily_available: false,
      safety_caveats: [
        { code: "custom_safety", severity: "warning", message: "offline" },
      ],
    };
    const pyOut = runPythonJson(PY_THEMES_RUNNER, {
      mode: "all",
      buckets: [docsBucket],
    });
    const tsOut = buildAllThemePackets([docsBucket]);
    assertZeroDiffs(pyOut, tsOut, "non-code-and-unavailable-safety");
  });

  test("rollup-only and partial-snapshot rollup overlays match Python with 0 diffs", () => {
    const rollupOnly = buildRollupOnlyBucket();
    const pyRollupOnly = runPythonJson(PY_THEMES_RUNNER, {
      mode: "bucket",
      bucket: rollupOnly,
    });
    const tsRollupOnly = buildBucketThemePackets(rollupOnly);
    assertZeroDiffs(pyRollupOnly, tsRollupOnly, "rollup-only-TH01-TH13");

    const partialBucket = {
      ...rollupOnly,
      tasks: buildRichCodeBucket().tasks!.slice(0, 5),
    };
    const pyPartial = runPythonJson(PY_THEMES_RUNNER, {
      mode: "bucket",
      bucket: partialBucket,
    });
    const tsPartial = buildBucketThemePackets(partialBucket);
    assertZeroDiffs(pyPartial, tsPartial, "partial-snapshot-rollup-TH01-TH13");
  });

  test("TH-13 fixture spike classifier edge cases match Python with 0 diffs", () => {
    const cases = [
      { events: [], as_of: "2026-10-24", safety_daily_available: true },
      { events: [], as_of: "2026-10-24", safety_daily_available: false },
      {
        events: [
          { ts: "2026-10-20T00:00:00Z", exposure_tier: "test_fixture_warning" },
          { ts: "2026-10-21T00:00:00Z", exposure_tier: "test_fixture_warning" },
        ],
        as_of: "2026-10-24",
        windows: { days: 14 },
      },
      {
        events: [],
        as_of: "2026-10-24",
        safety_daily_rows: [
          { date: "2026-09-20", fixture_warnings: 1 },
          { date: "2026-10-20", fixture_warnings: 6 },
        ],
      },
      {
        events: [],
        as_of: "2026-10-24",
        safety_daily_rows: [
          { date: "2026-09-15", fixture_warnings: 9 },
          { date: "2026-09-25", fixture_warnings: 9 },
          { date: "2026-10-20", fixture_warnings: 1 },
        ],
      },
    ];
    const pySpikes = runPythonJson(PY_THEMES_RUNNER, { mode: "spike", cases });
    const tsSpikes = cases.map((c) =>
      th13FixtureSpike(c.events, {
        asOfRaw: c.as_of,
        safetyDailyRows: c.safety_daily_rows,
        safetyDailyAvailable: c.safety_daily_available,
        windows: c.windows,
      }),
    );
    assertZeroDiffs(pySpikes, tsSpikes, "th13-fixture-spike");
  });

  test("fallback paths (empty tool_calls, git-only faults, legacy rollup, daily_series) match Python", () => {
    const edgeBuckets = buildEdgeCaseBuckets();
    const pyOut = runPythonJson(PY_THEMES_RUNNER, {
      mode: "all",
      buckets: edgeBuckets,
    });
    const tsOut = buildAllThemePackets(edgeBuckets);
    assertZeroDiffs(pyOut, tsOut, "edge-fallback-buckets-TH01-TH13");
  });

  test("core exports, registry invariants, giniCoefficient, and parseIsoUtc", () => {
    expect(Object.keys(THEME_REGISTRY)).toEqual([
      "TH-01",
      "TH-02",
      "TH-03",
      "TH-04",
      "TH-05",
      "TH-06",
      "TH-07",
      "TH-08",
      "TH-09",
      "TH-10",
      "TH-11",
      "TH-12",
      "TH-13",
    ]);
    expect(ENV_FAILURE_CATEGORIES.length).toBeGreaterThan(0);
    expect(giniCoefficient([1, 1, 1])).toBe(0);
    expect(giniCoefficient([0, 0, 10])).toBe(0.6667);
    expect(parseIsoUtc("2026-10-24T12:00:00Z")).toBe(1792843200);
    expect(parseIsoUtc("2026-02-30")).toBeNull();
    expect(() => buildThemePacket("TH-99", { project_bucket: "x" })).toThrow(
      RangeError,
    );
  });
});
