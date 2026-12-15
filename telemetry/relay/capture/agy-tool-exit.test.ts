import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyNormalizer } from "../../gateway/normalizers/agy";
import { loadRelayConfig, type RelayConfig } from "../../protocol/config";
import { SIGNATURE_CHARS } from "../../protocol/metadata";
import { processAgyHookEvent } from "./agy";
import { recordToolExits, resolveToolExit } from "./agy-tool-exit";
import {
  lookupStepExitInTranscript,
  readNewPlannerSteps,
} from "./agy-transcript";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agy-exit-"));
  tempDirs.push(dir);
  return dir;
}

function makeConfig(dir: string): RelayConfig {
  return {
    ...loadRelayConfig({
      configPath: join(dir, "missing-relay.toml"),
      env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: join(dir, "state") },
      home: dir,
    }),
    stateDir: join(dir, "state"),
    hostId: "test-host",
    promptExport: false,
  };
}

function readToolSpans(stateDir: string): Array<Record<string, unknown>> {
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
      if (String(sp["name"] ?? "").startsWith("execute_tool ")) out.push(sp);
    }
  }
  return out;
}

function spanAttrMap(span: Record<string, unknown>): Record<string, unknown> {
  const attrs = (span["attributes"] ?? []) as Array<{
    key: string;
    value: Record<string, unknown>;
  }>;
  const map: Record<string, unknown> = {};
  for (const kv of attrs) {
    const v = kv.value;
    if ("stringValue" in v) map[kv.key] = v["stringValue"];
    else if ("intValue" in v) map[kv.key] = Number(v["intValue"]);
    else if ("doubleValue" in v) map[kv.key] = v["doubleValue"];
    else if ("boolValue" in v) map[kv.key] = v["boolValue"];
  }
  return map;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("AGY transcript tool exit extraction and lookup", () => {
  test("readNewPlannerSteps extracts planner steps and bounded tool exits in one pass", () => {
    const dir = makeTempDir();
    const transcriptPath = join(dir, "transcript.jsonl");
    const longErr = `Error: ${"x".repeat(600)}`;
    const lines = [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        model: "gemini-2.5-pro",
        status: "DONE",
        created_at: "2026-12-15T10:00:00Z",
        input_tokens: 100,
        output_tokens: 20,
        cache_read_tokens: 50,
      }),
      JSON.stringify({
        type: "RUN_COMMAND",
        step_index: 2,
        exit_code: 0,
        content:
          "Command exited with code 0.\n\nCommand output:\nError: ignored",
      }),
      JSON.stringify({
        type: "RUN_COMMAND",
        step_index: 3,
        exit_code: 2,
        content: `Command exited with code 2.\n\nCommand output:\n\n---\n${longErr}\nsecond line`,
      }),
    ];
    writeFileSync(transcriptPath, `${lines.join("\n")}\n`, "utf8");

    const seen = new Set<number>();
    const res = readNewPlannerSteps(transcriptPath, 0, seen, 1_000n);
    expect(res.steps).toHaveLength(1);
    expect(res.toolExits).toHaveLength(2);
    expect(res.toolExits[0]).toEqual({
      stepIndex: 2,
      exitCode: 0,
      errorSummary: "",
    });
    expect(res.toolExits[1]!.stepIndex).toBe(3);
    expect(res.toolExits[1]!.exitCode).toBe(2);
    expect(res.toolExits[1]!.errorSummary.length).toBe(400);
    expect(res.toolExits[1]!.errorSummary.startsWith("Error: xxx")).toBe(true);
  });

  test("lookupStepExitInTranscript scans only the last 64 KiB of transcript.jsonl", () => {
    const dir = makeTempDir();
    const transcriptPath = join(dir, "transcript.jsonl");
    const oldEntry = JSON.stringify({
      type: "RUN_COMMAND",
      step_index: 1,
      exit_code: 1,
      content: "Command output:\nError: old failure",
    });
    const padding =
      `${JSON.stringify({ type: "NOTE", pad: "a".repeat(2000) })}\n`.repeat(40);
    const recentEntry = JSON.stringify({
      type: "RUN_COMMAND",
      step_index: 99,
      exit_code: 127,
      content: "Command output:\nzsh:1: command not found: missing_cli",
    });
    writeFileSync(
      transcriptPath,
      `${oldEntry}\n${padding}${recentEntry}\n`,
      "utf8",
    );

    expect(lookupStepExitInTranscript(transcriptPath, 1)).toBeNull();
    expect(lookupStepExitInTranscript(transcriptPath, 99)).toEqual({
      stepIndex: 99,
      exitCode: 127,
      errorSummary: "zsh:1: command not found: missing_cli",
    });
  });
});

describe("AGY tool exit state bounding and resolution", () => {
  test("recordToolExits bounds exit codes to 200 and sanitized signatures to 50", () => {
    const state: Record<string, unknown> = {};
    const exits = Array.from({ length: 230 }, (_, i) => ({
      stepIndex: i,
      exitCode: i % 2 === 0 ? 0 : 1,
      errorSummary:
        i % 2 === 0
          ? "Error: should not store on exit 0"
          : `Error: failed on /Users/alice/repo/file_${i}.ts with token ghp_SecretTokenCanary1234567890abcd`,
    }));
    recordToolExits(state, exits);

    const codes = state["step_exit_codes"] as Record<string, number>;
    const sigs = state["step_error_sigs"] as Record<string, string>;
    expect(Object.keys(codes)).toHaveLength(200);
    expect(codes["0"]).toBeUndefined();
    expect(codes["229"]).toBe(1);
    expect(Object.keys(sigs)).toHaveLength(50);
    expect(sigs["228"]).toBeUndefined();
    const latestSig = sigs["229"] ?? "";
    expect(latestSig.length).toBeLessThanOrEqual(SIGNATURE_CHARS);
    expect(latestSig).not.toContain("ghp_SecretTokenCanary");
    expect(latestSig).not.toContain("/Users/alice");
  });

  test("resolveToolExit checks direct payload fields, text output, state cache, and transcript", () => {
    const dir = makeTempDir();
    const transcriptPath = join(dir, "transcript.jsonl");
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 42,
        exit_code: 3,
        content: "Command output:\nError: from transcript",
      })}\n`,
      "utf8",
    );

    const check = (
      payload: Record<string, unknown>,
      state: Record<string, unknown>,
      stepIdx: number,
    ) => resolveToolExit({ payload, state, stepIdx, transcriptPath });

    expect(check({ exitCode: 0 }, {}, 1)).toEqual({
      exitCode: 0,
      errorSummary: "",
    });
    expect(check({ toolResult: { exit_code: 2 } }, {}, 1)).toEqual({
      exitCode: 2,
      errorSummary: "",
    });
    expect(
      check(
        {
          toolResponse:
            "Command exited with code 127.\n\nCommand output:\ncommand not found: nope",
        },
        {},
        1,
      ),
    ).toEqual({ exitCode: 127, errorSummary: "command not found: nope" });
    expect(
      check(
        {},
        {
          step_exit_codes: { "10": 1 },
          step_error_sigs: { "10": "Error: cached failure" },
        },
        10,
      ),
    ).toEqual({ exitCode: 1, errorSummary: "Error: cached failure" });
    expect(check({}, {}, 42)).toEqual({
      exitCode: 3,
      errorSummary: "Error: from transcript",
    });
  });

  test("end-to-end PostToolUse records agy.command.exit_code, marks non-zero as error, and does not scan stdout for exposures", () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir);
    const transcriptPath = join(dir, "transcript.jsonl");
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          type: "RUN_COMMAND",
          step_index: 5,
          exit_code: 1,
          content:
            "Command exited with code 1.\n\nCommand output:\nError: auth failed with ghp_StdoutShouldNotTriggerExposure1234",
        }),
        JSON.stringify({
          type: "RUN_COMMAND",
          step_index: 6,
          exit_code: 0,
          content: "Command exited with code 0.\n\nCommand output:\nok",
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    processAgyHookEvent(
      {
        conversationId: "conv-exit-e2e",
        transcriptPath,
        stepIdx: 5,
        toolCall: {
          id: "tc-fail",
          name: "run_command",
          args: { CommandLine: "bun test" },
        },
        error: "",
      },
      cfg,
      { eventOverride: "PostToolUse", serviceVersion: "2.0.0" },
    );

    processAgyHookEvent(
      {
        conversationId: "conv-exit-e2e",
        transcriptPath,
        stepIdx: 6,
        toolCall: {
          id: "tc-ok",
          name: "run_command",
          args: { CommandLine: "echo hi" },
        },
        error: "",
      },
      cfg,
      { eventOverride: "PostToolUse", serviceVersion: "2.0.0" },
    );

    const spans = readToolSpans(cfg.stateDir);
    expect(spans).toHaveLength(2);
    const byCallId = new Map(
      spans.map((sp) => {
        const attrs = spanAttrMap(sp);
        return [String(attrs["gen_ai.tool.call.id"] ?? ""), attrs] as const;
      }),
    );
    const failAttrs = byCallId.get("tc-fail")!;
    expect(failAttrs).toBeDefined();
    expect(failAttrs["agy.command.exit_code"]).toBe(1);
    expect(failAttrs["agy.tool.status"]).toBe("error");
    expect(String(failAttrs["agy.error.signature"])).toContain(
      "Error: auth failed",
    );
    expect(String(failAttrs["agy.error.signature"])).not.toContain(
      "ghp_StdoutShouldNotTriggerExposure",
    );
    expect(String(failAttrs["agy.error.signature_hash"]).length).toBe(16);
    expect(failAttrs["x.exposure_kinds"]).toBeUndefined();

    const okAttrs = byCallId.get("tc-ok")!;
    expect(okAttrs).toBeDefined();
    expect(okAttrs["agy.command.exit_code"]).toBe(0);
    expect(okAttrs["agy.tool.status"]).toBe("ok");
    expect(okAttrs["agy.error.signature"]).toBeUndefined();
  });

  test("agyNormalizer emits exit_code and failed outcome for non-zero agy.command.exit_code", () => {
    const res = agyNormalizer.normalize(
      {
        name: "execute_tool run_command",
        ts: "2026-12-15T10:00:00.000Z",
        durationMs: 250,
        attrs: {
          "gen_ai.conversation.id": "conv-norm-1",
          "gen_ai.tool.call.id": "call-1",
          "gen_ai.tool.name": "run_command",
          "agy.tool.status": "ok",
          "agy.command.exit_code": 2,
          "agy.error.signature": "Error: test failed",
          "agy.error.signature_hash": "0123456789abcdef",
        },
      },
      {
        hostId: "test-host",
        harnessVersion: "2.0.0",
        sourceMode: "relay_hook",
        promptExport: false,
      },
    );
    const toolResult = res.events.find((e) => e.event_type === "tool_result");
    expect(toolResult).toMatchObject({
      outcome: "failed",
      exit_code: 2,
      error_signature: "Error: test failed",
      error_signature_hash: "0123456789abcdef",
    });
  });
});
