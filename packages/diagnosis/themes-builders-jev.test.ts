/**
 * Comprehensive unit tests for `jev-actions`, `theme-builders`,
 * `theme-builders-rollup`, and `themes`.
 */

import { describe, expect, test } from "bun:test";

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
  buildEdgeCaseBuckets,
  buildRichCodeBucket,
  buildRollupOnlyBucket,
  fakeJevPost,
} from "./themes-test-fixtures";

describe("jev-actions evaluation and validation", () => {
  test("QUESTION_VERSIONS, buildActionState redaction, and evaluateFlaggedSlice work deterministically", async () => {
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
      diff_summary: `file=/Users/alice/repo/t.py token=xK9mP2qR7vN4bL8zW1cF ${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
      extra_field: "ignored",
    };

    expect(Object.keys(QUESTION_VERSIONS).sort()).toEqual([
      "comment_value",
      "rule_mechanizable",
      "test_assertion_weakened",
    ]);
    for (const v of Object.values(QUESTION_VERSIONS)) {
      expect(v).toMatch(/^[0-9a-f]{16}$/);
    }

    const builtState = buildActionState("test_assertion_weakened", stateSample);
    expect(builtState["extra_field"]).toBeUndefined();
    expect(String(builtState["diff_summary"])).not.toContain("/Users/alice");
    expect(String(builtState["diff_summary"])).not.toContain(
      "xK9mP2qR7vN4bL8zW1cF",
    );
    expect(String(builtState["diff_summary"])).not.toContain(
      "k9Mp2qR7vN4bL8zW1cFh",
    );

    const weakRes = await evaluateFlaggedSlice(
      "test_assertion_weakened",
      sliceInputs.test_assertion_weakened,
      { key: "k", post: fakeJevPost, maxItems: 5, clock: () => 0 },
    );
    expect(weakRes.evaluated).toBe(1);
    expect(weakRes.skipped).toBeGreaterThanOrEqual(2);
    expect(weakRes.failed).toBe(2);
    expect(weakRes.requested).toBe(6);
    expect(weakRes.capped_to).toBe(5);

    const ruleRes = await evaluateFlaggedSlice(
      "rule_mechanizable",
      sliceInputs.rule_mechanizable,
      { key: "k", post: fakeJevPost, maxItems: 5, clock: () => 0 },
    );
    expect(ruleRes.evaluated).toBe(1);
    expect(ruleRes.results[0]).toMatchObject({
      status: "evaluated",
      score: 0.82,
    });

    const commentRes = await evaluateFlaggedSlice(
      "comment_value",
      sliceInputs.comment_value,
      { key: "k", post: fakeJevPost, maxItems: 5, clock: () => 0 },
    );
    expect(commentRes.evaluated).toBe(1);
    expect(commentRes.results[0]).toMatchObject({
      status: "evaluated",
      choice: "explanatory_why",
    });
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

describe("TH-01..TH-13 builders, rollups, and themes", () => {
  test("builds all 13 themes on rich code repo bucket with jevRunner deterministically", () => {
    const bucket = buildRichCodeBucket();
    const seenActions: string[] = [];
    const tsPackets = buildBucketThemePackets(bucket, {
      jevRunner: (aid, cands) => {
        seenActions.push(aid);
        return { action_id: aid, evaluated: cands.length };
      },
    });
    expect(tsPackets).toHaveLength(13);
    expect(tsPackets.map((p) => p["theme_id"])).toEqual(
      Object.keys(THEME_REGISTRY),
    );
    expect(seenActions.length).toBeGreaterThan(0);
    expect(
      buildBucketThemePackets(bucket, {
        jevRunner: (aid, cands) => ({
          action_id: aid,
          evaluated: cands.length,
        }),
      }),
    ).toEqual(tsPackets);
  });

  test("calendar window mode with asOf builds all 13 theme packets", () => {
    const bucket = buildRichCodeBucket();
    const tsPackets = buildBucketThemePackets(bucket, {
      trendGate: makeTrendGate("calendar", { asOf: "2026-10-24" }),
    });
    expect(tsPackets).toHaveLength(13);
    expect(tsPackets.map((p) => p["theme_id"])).toEqual(
      Object.keys(THEME_REGISTRY),
    );
  });

  test("non-code tier C bucket marks code-only themes not_applicable and preserves safety caveats", () => {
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
    const tsOut = buildAllThemePackets([docsBucket]);
    const packets = tsOut["docs:planning"]!;
    expect(packets).toHaveLength(13);
    const th13 = packets.find((p) => p.theme_id === "TH-13")!;
    expect(th13.data_caveats.some((c) => c["code"] === "custom_safety")).toBe(
      true,
    );
  });

  test("rollup-only and partial-snapshot rollup overlays build 13 packets cleanly", () => {
    const rollupOnly = buildRollupOnlyBucket();
    const tsRollupOnly = buildBucketThemePackets(rollupOnly);
    expect(tsRollupOnly).toHaveLength(13);

    const partialBucket = {
      ...rollupOnly,
      tasks: buildRichCodeBucket().tasks!.slice(0, 5),
    };
    const tsPartial = buildBucketThemePackets(partialBucket);
    expect(tsPartial).toHaveLength(13);
  });

  test("TH-13 fixture spike classifier handles empty, unavailable, event, and daily-row spikes", () => {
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
    const tsSpikes = cases.map((c) =>
      th13FixtureSpike(c.events, {
        asOfRaw: c.as_of,
        safetyDailyRows: c.safety_daily_rows,
        safetyDailyAvailable: c.safety_daily_available,
        windows: c.windows,
      }),
    );
    expect(tsSpikes).toHaveLength(5);
    expect(tsSpikes[0]?.["state"]).toBe("stable");
    expect(tsSpikes[1]?.["state"]).toBe("insufficient_baseline");
    expect(tsSpikes[2]?.["recent_14d"]).toBe(2);
    expect(tsSpikes[3]?.["state"]).toBe("worsening");
    expect(tsSpikes[4]?.["state"]).toBe("improving");
  });

  test("fallback paths (empty tool_calls, git-only faults, legacy rollup, daily_series) succeed", () => {
    const edgeBuckets = buildEdgeCaseBuckets();
    const tsOut = buildAllThemePackets(edgeBuckets);
    expect(Object.keys(tsOut).length).toBe(edgeBuckets.length);
    for (const packets of Object.values(tsOut)) {
      expect(packets).toHaveLength(13);
    }
  });

  test("core exports, registry invariants, and TH-10 zero-edit null rate (#345)", () => {
    expect(Object.keys(THEME_REGISTRY)).toEqual(
      Array.from(
        { length: 13 },
        (_, i) => `TH-${String(i + 1).padStart(2, "0")}`,
      ),
    );
    expect(ENV_FAILURE_CATEGORIES.length).toBeGreaterThan(0);
    expect(giniCoefficient([1, 1, 1])).toBe(0);
    expect(giniCoefficient([0, 0, 10])).toBe(0.6667);
    expect(parseIsoUtc("2026-10-24T12:00:00Z")).toBe(1792843200);
    expect(parseIsoUtc("2026-02-30")).toBeNull();
    expect(() => buildThemePacket("TH-99", { project_bucket: "x" })).toThrow(
      RangeError,
    );
    const snap = {
      project_bucket: "p",
      tasks: [{ task_id: "t1", edited_source_code: 0, post_edit_vcs_diff: 0 }],
    };
    const roll = {
      project_bucket: "p",
      rollup_rows: [{ tasks: 3, edited_source_tasks: 0 }],
    };
    const th10Snap = buildThemePacket("TH-10", snap).deterministic_tables;
    const th10Roll = buildThemePacket("TH-10", roll).deterministic_tables;
    expect(th10Snap["gate_and_diff_hygiene"]).toMatchObject({
      total_tasks: 1,
      edit_tasks: 0,
      post_edit_vcs_diff_rate: null,
      with_diff_correction_rate: null,
      without_diff_correction_rate: null,
    });
    expect(th10Roll["gate_and_diff_hygiene"]).toMatchObject({
      edit_tasks: 0,
      post_edit_vcs_diff_rate: null,
    });
  });
});
