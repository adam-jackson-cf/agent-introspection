import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRelayConfig, type RelayConfig } from "../../protocol/config";
import { processAgyHookEvent } from "./agy";
import { resolvePlannerStepTimings } from "./agy-step-timing";

const makeConfig = (dir: string): RelayConfig => ({
  ...loadRelayConfig({
    configPath: join(dir, "missing-relay.toml"),
    env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: join(dir, "state") },
    home: dir,
  }),
  stateDir: join(dir, "state"),
  hostId: "test-host",
  promptExport: false,
});

const readChatSpans = (stateDir: string): Array<Record<string, unknown>> => {
  const spoolDir = join(stateDir, "spool");
  const out: Array<Record<string, unknown>> = [];
  for (const name of readdirSync(spoolDir)) {
    if (!name.endsWith(".json")) continue;
    const item = JSON.parse(readFileSync(join(spoolDir, name), "utf8")) as {
      kind?: string;
      payload?: { items?: Array<Record<string, unknown>> };
    };
    if (item.kind !== "agy_span") continue;
    for (const sp of item.payload?.items ?? []) {
      if (sp["name"] === "chat") out.push(sp);
    }
  }
  return out;
};

describe("AGY planner step duration resolution", () => {
  test("measures millisecond wall time even when transcript created_at is whole-second truncated", () => {
    const tPre = 1_797_280_000_800_000_000n;
    const tCreated = 1_797_280_000_000_000_000n;
    const tPost = 1_797_280_006_200_000_000n;
    const [win] = resolvePlannerStepTimings({
      createdAtList: [tCreated],
      prevStart: tPre,
      effectiveEndNs: tPost,
    });
    expect(win).toEqual({ startNs: tPre, endNs: tPost });
    expect(Number(win!.endNs - win!.startNs) / 1e9).toBeCloseTo(5.4, 3);
  });

  test("caps ancient replay steps at 0s instead of inventing huge durations", () => {
    const tAncient = 1_700_000_000_000_000_000n;
    const tNow = 1_797_280_006_200_000_000n;
    const [win] = resolvePlannerStepTimings({
      createdAtList: [tAncient],
      prevStart: tNow,
      effectiveEndNs: tNow,
    });
    expect(win).toEqual({ startNs: tAncient, endNs: tAncient });
  });

  test("end-to-end PreInvocation -> delayed flush at PostToolUse preserves LLM duration without tool runtime", () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-timing-"));
    const cfg = makeConfig(dir);
    const transcriptPath = join(dir, "transcript.jsonl");
    writeFileSync(transcriptPath, "", "utf8");

    const t0 = BigInt(Date.parse("2026-12-14T20:00:00.800Z")) * 1_000_000n;
    const tPostInv =
      BigInt(Date.parse("2026-12-14T20:00:06.200Z")) * 1_000_000n;
    const tPostTool =
      BigInt(Date.parse("2026-12-14T20:00:18.000Z")) * 1_000_000n;

    processAgyHookEvent(
      {
        conversationId: "conv-timing-1",
        modelName: "gemini-4-neon-high",
        transcriptPath,
        cwd: "/repo",
      },
      cfg,
      { eventOverride: "PreInvocation", nowNs: t0, serviceVersion: "2.0.0" },
    );

    // PostInvocation fires before transcript.jsonl flushes step 1
    processAgyHookEvent(
      {
        conversationId: "conv-timing-1",
        modelName: "gemini-4-neon-high",
        transcriptPath,
      },
      cfg,
      {
        eventOverride: "PostInvocation",
        nowNs: tPostInv,
        serviceVersion: "2.0.0",
      },
    );

    // Transcript flushes with whole-second truncated created_at (before PreInvocation ms)
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        model: "gemini-4-neon-high",
        status: "DONE",
        created_at: "2026-12-14T20:00:00Z",
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_tokens: 500,
        tool_calls: [{ id: "tc-1" }],
      })}\n`,
      "utf8",
    );

    // PostToolUse runs 11.8s later after tool execution finishes
    processAgyHookEvent(
      {
        conversationId: "conv-timing-1",
        transcriptPath,
        toolCall: { id: "tc-1", name: "read_file", args: { Path: "/repo/a" } },
      },
      cfg,
      {
        eventOverride: "PostToolUse",
        nowNs: tPostTool,
        serviceVersion: "2.0.0",
      },
    );

    const chats = readChatSpans(cfg.stateDir);
    expect(chats).toHaveLength(1);
    const startNs = BigInt(String(chats[0]!["startTimeUnixNano"]));
    const endNs = BigInt(String(chats[0]!["endTimeUnixNano"]));
    expect(startNs).toBe(t0);
    expect(endNs).toBe(tPostInv);
    expect(Number(endNs - startNs) / 1e9).toBeCloseTo(5.4, 3);
  });
});
