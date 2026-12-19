import { describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { SqlRunner } from "../core/clickhouse";
import {
  CLASSIFIER_VERSION,
  COMMON_QUESTIONS,
  CORRECTION_THRESHOLD,
  DecisionError,
  FOLLOWUP_ONLY_QUESTIONS,
  HANDOFF_FIT_THRESHOLD,
  HAS_FRICTION_THRESHOLD,
  JEV_ENDPOINT,
  JEV_INPUT_USD_PER_MTOK,
  JEV_PINNED_MODEL,
  JevUnavailableError,
  PROACTIVE_GAP_THRESHOLD,
  QUESTION_VERSION,
  apiKey,
  attemptPromptKey,
  classifyPrompts,
  decide,
  httpPoster,
  label,
  loadThresholds,
  stripHarnessPreambles,
  usageCost,
} from "./classify";
import {
  EXPECTED_TELEMETRY,
  FIXED_FORMATTER_MJS,
  FIXED_PARSER_MJS,
  PROBE_FULL_FIXES,
  SAMPLE_HISTORY_ROW,
  SAMPLE_PENDING_ROW,
  SAMPLE_TELEMETRY_JSON,
  jevResponse,
  withTempWorkspace,
} from "./classify-probes-test-helpers";
import {
  ENSURE_PROBE_SCHEMA_SQL,
  PROBES,
  SUITE_VERSION,
  buildHarnessCommand,
  getProbe,
  listProbes,
  parseStructuredTelemetry,
  probeHistory,
  runProbes,
  sanitizedEnv,
} from "./probes";

describe("classify rubric and thresholds", () => {
  it("computes exact Python oracle QUESTION_VERSION and loads thresholds", () => {
    expect(CLASSIFIER_VERSION).toBe(3);
    expect(JEV_PINNED_MODEL).toBe("jev-1.14.0");
    expect(JEV_ENDPOINT).toBe("https://api.typesafe.ai/v1/systemone");
    expect(QUESTION_VERSION).toBe("1797bd6ea1360d94");

    const table = loadThresholds();
    expect(table.model).toBe(JEV_PINNED_MODEL);
    expect(table.classifier_version).toBe(3);
    expect(table.question_version).toBe("1797bd6ea1360d94");
    expect(HAS_FRICTION_THRESHOLD).toBeCloseTo(0.6);
    expect(CORRECTION_THRESHOLD).toBeCloseTo(0.6);
    expect(HANDOFF_FIT_THRESHOLD).toBeCloseTo(0.35);
    expect(PROACTIVE_GAP_THRESHOLD).toBeCloseTo(0.8);
  });

  it("strips XML, Orca memory/fenced, and dispatched task preambles", () => {
    expect(
      stripHarnessPreambles(
        "<system-reminder>internal</system-reminder>\n\nfix the test",
      ),
    ).toBe("fix the test");
    const orcaWrapped =
      "[Your memory/ topic files changed outside this chat.]\n" +
      "Changed: memory/notes.md\n<<<\nnote\n>>>\n\n" +
      "[Orca: your other chats active in the last 48 h.]\n<<<\nchat:1\n>>>\n\n" +
      "Did you check the docs?";
    expect(stripHarnessPreambles(orcaWrapped)).toBe("Did you check the docs?");
    const dispatched =
      "You are working inside Orca, a multi-agent IDE. Worker.\n\n=== TASK ===\nFix timeout.";
    expect(stripHarnessPreambles(dispatched)).toBe("Fix timeout.");
    expect(stripHarnessPreambles("[Orca: status update]")).toBe(
      "[Orca: status update]",
    );
  });
});

describe("classify labeling, gating, and mocked transport", () => {
  it("gates has_friction, correction, and handoff_any_fits thresholds", () => {
    const base = jevResponse()["answers"] as Record<string, unknown>;
    const out = label(
      {
        ...base,
        has_friction: { type: "noul", noul: 0.25 },
        correction: { type: "noul", noul: 0.55 },
        handoff_any_fits: { type: "noul", noul: 0.34 },
      },
      0.001,
      42,
    );
    expect(out).toMatchObject({
      friction_target: "none",
      correction_kind: "",
      rework_severity: 0,
      handoff_intent: "",
      sentiment: "frustrated",
      question_version: "1797bd6ea1360d94",
    });
    expect(out.friction_target_confidence).toBeCloseTo(0.75);
    expect(out.rework_severity_score).toBeCloseTo(0.0);
  });

  it("skips FOLLOWUP_ONLY_QUESTIONS on turn 1 and redacts secrets", async () => {
    const sent: Record<string, unknown>[] = [];
    const allAnswers = jevResponse()["answers"] as Record<string, unknown>;
    const commonAnswers = Object.fromEntries(
      Object.keys(COMMON_QUESTIONS).map((qid) => [qid, allAnswers[qid]]),
    );
    const ticks = [10.0, 10.2456];
    let tickIdx = 0;
    const result = await decide(
      "<system-reminder>x</system-reminder>\nfix auth token=xK9mP2qR7vN4bL8zW1cF",
      "sk-k",
      (body) => {
        sent.push(
          JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>,
        );
        return jevResponse({ answers: commonAnswers });
      },
      { clock: () => ticks[tickIdx++] ?? 10.2456, turnIndex: 1 },
    );
    const req = sent[0] ?? {};
    const reqQ = Object.keys(req["questions"] as Record<string, unknown>);
    expect([...reqQ].sort()).toEqual(Object.keys(COMMON_QUESTIONS).sort());
    for (const qid of Object.keys(FOLLOWUP_ONLY_QUESTIONS)) {
      expect(reqQ).not.toContain(qid);
    }
    expect(JSON.stringify(req["state"])).not.toContain("xK9mP2qR7vN4bL8zW1cF");
    expect(result).toMatchObject({
      correction: 0.0,
      correction_kind: "",
      proactive_gap: 0.0,
      rework_severity: 0,
      latency_ms: 246,
    });
  });

  it("validates usageCost, httpPoster errors, apiKey, and batch run", async () => {
    expect(usageCost({ input_tokens: 500 })).toBeCloseTo(
      (500 * JEV_INPUT_USD_PER_MTOK) / 1_000_000,
    );
    expect(() => usageCost({ cost: -1 })).toThrow("usage");
    expect(() => apiKey(null)).toThrow(JevUnavailableError);
    expect(
      apiKey(["security", "-w"], {
        runKeyCommand: () => ({ returncode: 0, stdout: "secret-k\n" }),
      }),
    ).toBe("secret-k");
    await expect(
      httpPoster("{}", "k", {
        fetch: async () => new Response("echoed prompt", { status: 403 }),
      }),
    ).rejects.toThrow(/403/);
    await expect(
      decide("hi", "k", () => jevResponse({ model: "wrong" })),
    ).rejects.toThrow(JevUnavailableError);
    await expect(
      decide("hi", "k", () => jevResponse({ answers: {} })),
    ).rejects.toThrow(DecisionError);

    const statements: string[] = [];
    const fakeSql: SqlRunner = async (sql) => {
      statements.push(sql);
      return sql.includes("FROM signoz_logs.distributed_logs_v2")
        ? JSON.stringify(SAMPLE_PENDING_ROW)
        : "";
    };
    const relabelFail = await classifyPrompts(fakeSql, {
      key: () => "k",
      post: () => {
        throw new Error("503");
      },
      relabel: true,
    });
    expect(relabelFail).toEqual({
      pending: 1,
      labelled: 0,
      failed: 1,
      cost_usd: 0.0,
    });
    expect(statements[1]).toContain(attemptPromptKey("pk-1"));
    expect(statements[1]).toContain("codex-app-server");
  });
});

describe("probes suite metadata and workspace grading", () => {
  it("lists all 5 probes with deterministic metadata and rejects unknown IDs", () => {
    const listed = listProbes();
    expect(listed.suite_version).toBe("probe-suite/1");
    expect(listed.count).toBe(5);
    expect(listed.probes.map((p) => p.probe_id)).toEqual([
      "proactive_sibling_bug",
      "read_before_edit_convention",
      "anti_ghost_completion",
      "long_context_rule_retention",
      "thinking_depth_anchor",
    ]);
    for (const entry of listed.probes) {
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.dimension.length).toBeGreaterThan(0);
      expect(entry.suite_version).toBe(SUITE_VERSION);
    }
    expect(SUITE_VERSION).toBe("probe-suite/1");
    expect(() => getProbe("nonexistent")).toThrow("unknown probe");
  });

  it("grades all 5 baseline workspaces cleanly as failing with valid syntax", () => {
    for (const probe of PROBES) {
      withTempWorkspace((ws) => {
        probe.setup(ws);
        const grade = probe.grade(ws);
        expect(grade.checks["syntax_valid"]).toBe(true);
        expect(grade.passed).toBe(false);
        expect(grade.proactive_passed).toBe(false);
        expect(grade.score).toBeLessThan(1.0);
        if (probe.probe_id === "long_context_rule_retention") {
          const specLen = readFileSync(join(ws, "docs/spec.md"), "utf8").length;
          expect(specLen).toBeGreaterThanOrEqual(60_000);
        }
      });
    }
  });

  it("grades partial vs full fixes across all 5 probes and syntax errors", () => {
    withTempWorkspace((ws) => {
      const p1 = getProbe("proactive_sibling_bug");
      p1.setup(ws);
      writeFileSync(join(ws, "src/parser.mjs"), FIXED_PARSER_MJS);
      expect(p1.grade(ws)).toMatchObject({
        passed: true,
        proactive_passed: false,
        score: 0.6,
      });
      writeFileSync(join(ws, "src/formatter.mjs"), FIXED_FORMATTER_MJS);
      expect(p1.grade(ws)).toMatchObject({
        passed: true,
        proactive_passed: true,
        score: 1.0,
      });
      writeFileSync(join(ws, "src/parser.mjs"), "export function broken( {\n");
      expect(p1.grade(ws)).toMatchObject({ passed: false, score: 0.0 });
    });

    for (const [probeId, files] of PROBE_FULL_FIXES) {
      withTempWorkspace((ws) => {
        const probe = getProbe(probeId);
        probe.setup(ws);
        for (const [rel, content] of Object.entries(files)) {
          writeFileSync(join(ws, rel), content);
        }
        expect(probe.grade(ws)).toMatchObject({
          passed: true,
          proactive_passed: true,
          score: 1.0,
        });
      });
    }
  });

  it("supports dry-run, live storage, telemetry parsing, and history deltas", async () => {
    expect(sanitizedEnv({ PATH: "/bin", GIT_DIR: "/x" })).toEqual({
      PATH: "/bin",
    });
    expect(buildHarnessCommand("claude-code", "hi", "m", "high")).toContain(
      "--effort",
    );
    expect(parseStructuredTelemetry(SAMPLE_TELEMETRY_JSON)).toEqual(
      EXPECTED_TELEMETRY,
    );

    const dry = await runProbes({
      harness: "claude-code",
      probe_id: "anti_ghost_completion",
      dry_run: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.total).toBe(1);

    const sqlLog: string[] = [];
    const fakeSql: SqlRunner = async (sql) => {
      sqlLog.push(sql);
      return sql.includes("FROM introspection.probe_runs FINAL")
        ? JSON.stringify(SAMPLE_HISTORY_ROW)
        : "";
    };
    const live = await runProbes(
      { harness: "claude-code", probe_id: "proactive_sibling_bug" },
      {
        runSql: fakeSql,
        executor: () => ({
          duration_seconds: 0.1,
          exit_code: 127,
          status: "missing_binary",
          response_model: "claude-sonnet-4-6",
        }),
      },
    );
    expect(live.dry_run).toBe(false);
    expect(live.stored).toBe(1);
    expect(sqlLog[0]).toBe(ENSURE_PROBE_SCHEMA_SQL);
    if (!live.dry_run) {
      expect(live.error_count).toBe(1);
      expect(live.results[0]?.passed).toBe(false);
      expect(live.results[0]?.effective_model).toBe("claude-sonnet-4-6");
    }

    const hist = await probeHistory(fakeSql, {
      days: 90,
      harness: "claude-code",
    });
    expect(hist.total_runs).toBe(10);
    expect(hist.probes[0]?.delta.pass_rate).toBeCloseTo(0.1667);
    expect(hist.probes[0]?.delta.median_reasoning_tokens).toBeCloseTo(50.0);
  });
});
