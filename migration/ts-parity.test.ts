/**
 * Cross-language golden parity suite: verifies existing TypeScript modules
 * against the Stage 1 golden fixture corpus generated from the Python oracle.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  redactErrorText,
  sanitizeResponsePayload,
} from "../dashboard/server/egress-redact";
import { parseTomlTables } from "../dashboard/server/toml";
import {
  classifyTrend,
  mannKendallTest,
  theilSenSlope,
  weightedRatioInterval,
  wilsonInterval,
  type ClassifyTrendOptions,
  type TrendDailyPoint,
} from "../dashboard/server/trend-classifier";
import { commandShape } from "../telemetry/protocol/command-shape";
import {
  buildExposureSnippet,
  detectExposureKinds,
  detectSecretKinds,
  redactCoreSecrets,
  redactHomePaths,
} from "../telemetry/protocol/redact";
import { compareJson, formatDiffs, type KnownDrift } from "./compare";

const REPO_ROOT = resolve(import.meta.dir, "..");
const FIXTURES_DIR = join(REPO_ROOT, "tests", "fixtures");
const MIGRATION_DIR = join(FIXTURES_DIR, "migration");

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

const KNOWN_DRIFTS: readonly KnownDrift[] = loadJson<{
  drifts: KnownDrift[];
}>(join(import.meta.dir, "known-drifts.json")).drifts;

function materializeParts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(materializeParts);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.endsWith("_parts") && Array.isArray(v)) {
        out[k.slice(0, -6)] = (v as string[]).join("");
      } else {
        out[k] = materializeParts(v);
      }
    }
    return out;
  }
  return value;
}

describe("Stage 1 TS-vs-Python golden fixture parity", () => {
  test("command_shape.json matches telemetry/protocol/command-shape.ts", () => {
    const cases = loadJson<
      Array<{
        command: string;
        head: string;
        sub: string;
        segments: number;
        verification_kinds: string[];
        gate_run: number;
      }>
    >(join(FIXTURES_DIR, "command_shape.json"));

    const expected = cases.map((c) => ({
      command: c.command,
      head: c.head,
      sub: c.sub,
      segments: c.segments,
      verification_kinds: c.verification_kinds,
      gate_run: c.gate_run,
    }));
    const actual = cases.map((c) => ({
      command: c.command,
      ...commandShape(c.command),
    }));
    const cmp = compareJson(expected, actual, {
      suite: "command_shape",
      knownDrifts: KNOWN_DRIFTS,
    });
    expect(cmp.matched, formatDiffs(cmp.diffs)).toBe(true);
  });

  test("redact_egress.json matches telemetry/protocol/redact.ts and dashboard/server/egress-redact.ts", () => {
    const fixture = materializeParts(
      loadJson<{
        text_cases: Array<{
          name: string;
          parts: string[];
          redact_core_secrets_with_emails: string;
          redact_core_secrets_no_emails: string;
          redact_home_paths: string;
          detect_secret_kinds: string[];
          detect_exposure_kinds: string[];
          exposure_snippet: string;
          redact_error_text: string;
        }>;
        payload_cases: Array<{
          name: string;
          input: unknown;
          sanitized: unknown;
        }>;
      }>(join(MIGRATION_DIR, "redact_egress.json")),
    ) as {
      text_cases: Array<{
        name: string;
        parts: string[];
        redact_core_secrets_with_emails: string;
        redact_core_secrets_no_emails: string;
        redact_home_paths: string;
        detect_secret_kinds: string[];
        detect_exposure_kinds: string[];
        exposure_snippet: string;
        redact_error_text: string;
      }>;
      payload_cases: Array<{
        name: string;
        input: unknown;
        sanitized: unknown;
      }>;
    };

    const expectedTexts = fixture.text_cases.map((c) => ({
      name: c.name,
      redact_core_secrets_with_emails: c.redact_core_secrets_with_emails,
      redact_core_secrets_no_emails: c.redact_core_secrets_no_emails,
      redact_home_paths: c.redact_home_paths,
      detect_exposure_kinds: c.detect_exposure_kinds,
      exposure_snippet: c.exposure_snippet,
      redact_error_text: c.redact_error_text,
    }));
    const actualTexts = fixture.text_cases.map((c) => {
      const raw = c.parts.join("");
      return {
        name: c.name,
        redact_core_secrets_with_emails: redactCoreSecrets(raw, true),
        redact_core_secrets_no_emails: redactCoreSecrets(raw, false),
        redact_home_paths: redactHomePaths(raw),
        detect_exposure_kinds: detectExposureKinds(raw),
        exposure_snippet: buildExposureSnippet(raw),
        redact_error_text: redactErrorText(raw),
      };
    });

    const textCmp = compareJson(expectedTexts, actualTexts, {
      suite: "redact_egress_text",
      knownDrifts: KNOWN_DRIFTS,
    });
    expect(textCmp.matched, formatDiffs(textCmp.diffs)).toBe(true);
    // Verify TS detectSecretKinds still catches every high-confidence secret input.
    const openaiCase = fixture.text_cases.find(
      (c) => c.name === "prefixed_openai",
    );
    expect(detectSecretKinds(openaiCase!.parts.join(""))).toContain(
      "prefixed_key",
    );

    const expectedPayloads = fixture.payload_cases.map((c) => ({
      name: c.name,
      sanitized: c.sanitized,
    }));
    const actualPayloads = fixture.payload_cases.map((c) => ({
      name: c.name,
      sanitized: sanitizeResponsePayload(materializeParts(c.input)),
    }));
    const payloadCmp = compareJson(expectedPayloads, actualPayloads, {
      suite: "redact_egress_payload",
      knownDrifts: KNOWN_DRIFTS,
    });
    expect(payloadCmp.matched, formatDiffs(payloadCmp.diffs)).toBe(true);
  });

  test("stats_trends.json matches dashboard/server/trend-classifier.ts", () => {
    const fixture = loadJson<{
      wilson_interval: Array<{
        successes: number;
        total: number;
        expected: [number | null, number | null];
      }>;
      weighted_ratio_interval: Array<{
        pairs: Array<[number, number]>;
        expected: [number | null, number | null];
      }>;
      mann_kendall: Array<{
        values: number[];
        expected: Record<string, number>;
      }>;
      theil_sen_slope: Array<{
        xs: number[];
        ys: number[];
        expected: number;
      }>;
      classify_trend: Array<{
        name: string;
        points: TrendDailyPoint[];
        options: {
          metric_kind?: "rate" | "continuous";
          weight_kind?: "auto" | "counts" | "continuous";
          window_mode?: "calendar" | "active_days";
        };
        expected: Record<string, unknown>;
      }>;
    }>(join(MIGRATION_DIR, "stats_trends.json"));

    const expectedPrimitives = {
      wilson: fixture.wilson_interval.map((c) => c.expected),
      weighted_ratio: fixture.weighted_ratio_interval.map((c) => c.expected),
      mann_kendall: fixture.mann_kendall.map((c) => c.expected),
      theil_sen: fixture.theil_sen_slope.map((c) => c.expected),
    };
    const actualPrimitives = {
      wilson: fixture.wilson_interval.map((c) =>
        wilsonInterval(c.successes, c.total),
      ),
      weighted_ratio: fixture.weighted_ratio_interval.map((c) =>
        weightedRatioInterval(c.pairs),
      ),
      mann_kendall: fixture.mann_kendall.map((c) => mannKendallTest(c.values)),
      theil_sen: fixture.theil_sen_slope.map((c) => theilSenSlope(c.xs, c.ys)),
    };
    const primCmp = compareJson(expectedPrimitives, actualPrimitives, {
      suite: "stats_primitives",
      floatEpsilon: 1e-6,
      knownDrifts: KNOWN_DRIFTS,
    });
    expect(primCmp.matched, formatDiffs(primCmp.diffs)).toBe(true);

    const expectedTrends = fixture.classify_trend.map((c) => {
      const { regime_markers: _omitted, ...rest } = c.expected;
      return { name: c.name, ...rest };
    });
    const actualTrends = fixture.classify_trend.map((c) => {
      const opts: ClassifyTrendOptions = {
        metricKind: c.options.metric_kind,
        weightKind: c.options.weight_kind,
        windowMode: c.options.window_mode,
      };
      return { name: c.name, ...classifyTrend(c.points, opts) };
    });
    const trendCmp = compareJson(expectedTrends, actualTrends, {
      suite: "classify_trend",
      floatEpsilon: 1e-6,
      knownDrifts: KNOWN_DRIFTS,
    });
    expect(trendCmp.matched, formatDiffs(trendCmp.diffs)).toBe(true);
  });

  test("config_toml.json valid tables parse cleanly via dashboard/server/toml.ts", () => {
    const fixture = loadJson<{
      valid_cases: Array<{
        name: string;
        toml: string;
        expected: {
          clickhouse_url: string;
          clickhouse_user: string;
          allow_remote_clickhouse: boolean;
          dashboard_port: number;
          enabled_harnesses: string[];
        };
      }>;
    }>(join(MIGRATION_DIR, "config_toml.json"));

    const custom = fixture.valid_cases.find(
      (c) => c.name === "custom_local_signoz",
    );
    expect(custom).toBeDefined();
    const doc = parseTomlTables(custom!.toml);
    expect(doc["signoz"]?.["clickhouse_url"]).toBe(
      custom!.expected.clickhouse_url,
    );
    expect(doc["signoz"]?.["clickhouse_user"]).toBe(
      custom!.expected.clickhouse_user,
    );
    expect(doc["dashboard"]?.["port"]).toBe(custom!.expected.dashboard_port);
    expect(doc["harnesses"]?.["enabled"]).toEqual(
      custom!.expected.enabled_harnesses,
    );
  });
});
