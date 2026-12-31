import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agyPassiveStdout,
  lookupParentConversationDetailed,
  processAgyHookEvent,
  processAgyStatusline,
} from "./capture/agy";
import {
  emitOmpEventDirect,
  emitOmpPromptDirect,
  normalizeOmpHook,
} from "./capture/omp";
import { loadRelayConfig, type RelayConfig } from "../protocol/config";
import { FIXED_TEST_EPOCH_MS, runDoctor, setFileMtimeMs } from "./support";
import {
  acquireFlushLock,
  enforceRingBuffer,
  flushSpool,
  getSpoolSummary,
  hasPartialSuccessRejections,
  quarantineSpoolItem,
  spoolDir,
  writeSpoolItem,
} from "./spool";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "edge-spool-"));
  tempDirs.push(dir);
  return dir;
}

function makeConfig(
  stateDir: string,
  overrides: Partial<RelayConfig> = {},
): RelayConfig {
  const base = loadRelayConfig({
    configPath: join(stateDir, "missing-relay.toml"),
    env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: stateDir },
    home: stateDir,
  });
  return { ...base, stateDir, hostId: "test-laptop", ...overrides };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("spool lock, ring buffer, omp direct ESM, and agy unification", () => {
  test("single-flight lock contends cleanly and recovers stale dead-PID locks", async () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir);

    const release = acquireFlushLock(dir);
    expect(release).not.toBeNull();
    expect(acquireFlushLock(dir)).toBeNull();
    const busyRes = await flushSpool(cfg);
    expect(busyRes.busy).toBe(true);
    release!();

    const lockPath = join(dir, "flush.lock");
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999999999, ts: FIXED_TEST_EPOCH_MS }),
    );
    setFileMtimeMs(lockPath, FIXED_TEST_EPOCH_MS);
    const recovered = acquireFlushLock(dir, FIXED_TEST_EPOCH_MS);
    expect(recovered).not.toBeNull();
    recovered!();
  });

  test("ring buffer evicts oldest files by size and age", () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, { spoolMaxBytes: 500, spoolMaxAgeSeconds: 60 });
    const now = FIXED_TEST_EPOCH_MS;
    const p1 = writeSpoolItem(
      cfg,
      "hook_event",
      { seq: 1, pad: "a".repeat(250) },
      now - 2000,
    );
    const p2 = writeSpoolItem(
      cfg,
      "hook_event",
      { seq: 2, pad: "b".repeat(250) },
      now - 1000,
    );
    const p3 = writeSpoolItem(
      cfg,
      "hook_event",
      { seq: 3, pad: "c".repeat(250) },
      now,
    );

    setFileMtimeMs(p1, now - 120_000);
    setFileMtimeMs(p2, now - 1000);
    setFileMtimeMs(p3, now);

    expect(enforceRingBuffer(cfg, now)).toBeGreaterThanOrEqual(2);
    const remaining = readdirSync(spoolDir(dir)).filter((n) =>
      n.endsWith(".json"),
    );
    expect(remaining.length).toBe(1);
  });

  test("omp direct ESM writes to spool without subprocess fork", () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, { promptExport: true });
    expect(
      emitOmpEventDirect(
        "tool_call",
        {
          session_id: "omp-s1",
          tool_use_id: "t1",
          tool_name: "bash",
          tool_input: { command: "bun test" },
        },
        { config: cfg, triggerFlush: false },
      ),
    ).toBe(1);
    expect(
      emitOmpPromptDirect("omp-s1", "hello world", {
        config: cfg,
        triggerFlush: false,
      }),
    ).toBe(true);
    expect(getSpoolSummary(dir).pending).toBe(2);
    expect(
      normalizeOmpHook("input", { session_id: "omp-s1", idle: true }),
    ).toEqual([]);
  });

  test("agy unified adapter handles transcript, sqlite parent, statusline, passive stdout, and exposures", async () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, { promptExport: false });

    const brainRoot = join(dir, "brain");
    const logDir = join(brainRoot, "child-conv-1", ".system_generated", "logs");
    mkdirSync(logDir, { recursive: true });
    const dbPath = join(brainRoot, "conversation_summaries.db");
    const db = new Database(dbPath);
    db.run(
      "CREATE TABLE conversation_parents (conversation_id TEXT, parent_id TEXT);",
    );
    db.run(
      "INSERT INTO conversation_parents VALUES ('child-conv-1', 'root-conv-0');",
    );
    db.close();

    // Native SQLite resolves parent linkage without requiring external sqlite3 CLI
    const nativeHit = lookupParentConversationDetailed(
      "child-conv-1",
      join(logDir, "transcript.jsonl"),
    );
    expect(nativeHit.parentId).toBe("root-conv-0");
    expect(nativeHit.checked).toBe(true);
    expect(nativeHit.backend).toBe("bun:sqlite");

    // Missing SQLite backend reports checked=false instead of poisoning parent_checked
    const missingBackend = lookupParentConversationDetailed(
      "child-conv-1",
      join(logDir, "transcript.jsonl"),
      { disableNativeSqlite: true, sqliteCli: "/nonexistent/sqlite3" },
    );
    expect(missingBackend.parentId).toBe("");
    expect(missingBackend.checked).toBe(false);
    expect(missingBackend.backend).toBe("unavailable");

    const transcriptPath = join(logDir, "transcript.jsonl");
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        model: "gemini-4-neon-high",
        status: "OK",
        created_at: "2026-12-11T10:00:00Z",
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_tokens: 800,
        thinking: "internal thought text NEVER EXPORTED",
        tool_calls: [{ id: "tc-1" }],
      })}\n{"partial_trailing_line":`,
      "utf8",
    );

    processAgyStatusline(
      {
        conversation_id: "child-conv-1",
        model: { id: "gemini-4-neon", effort: "high" },
      },
      cfg,
    );

    expect(agyPassiveStdout("PreToolUse")).toBe("");
    expect(agyPassiveStdout("Stop")).toBe('{"decision":""}\n');
    expect(agyPassiveStdout("SessionStart")).toBe("{}\n");

    const r1 = processAgyHookEvent(
      {
        conversationId: "child-conv-1",
        modelName: "gemini-4-neon",
        transcriptPath,
        cwd: "/Users/alice/Projects/app",
        lastUserInput: `Check token ${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`,
      },
      cfg,
      { eventOverride: "PreInvocation", serviceVersion: "2.0.0" },
    );
    expect(r1.stdout).toBe("{}\n");
    expect(r1.logsEnqueued).toBe(1);

    const r2 = processAgyHookEvent(
      {
        conversationId: "child-conv-1",
        toolCall: { id: "tc-1", name: "run_command" },
      },
      cfg,
      { eventOverride: "PreToolUse", serviceVersion: "2.0.0" },
    );
    expect(r2.stdout).toBe("");

    const r3 = processAgyHookEvent(
      {
        conversationId: "child-conv-1",
        transcriptPath,
        cwd: "/Users/alice/Projects/app",
        toolCall: {
          id: "tc-1",
          name: "run_command",
          args: { CommandLine: "curl -u bob:SecretAgyPass99 https://api.corp" },
        },
        error: "",
      },
      cfg,
      { eventOverride: "PostToolUse", serviceVersion: "2.0.0" },
    );
    expect(r3.spansEnqueued).toBe(2);

    const r4 = processAgyHookEvent(
      {
        conversationId: "child-conv-1",
        transcriptPath,
        cwd: "/Users/alice/Projects/app",
        terminationReason: "COMPLETE",
      },
      cfg,
      { eventOverride: "Stop", serviceVersion: "2.0.0" },
    );
    expect(r4.stdout).toBe('{"decision":""}\n');
    expect(r4.spansEnqueued).toBe(1);

    const texts = await Promise.all(
      readdirSync(spoolDir(dir))
        .filter((n) => n.endsWith(".json"))
        .map((n) => Bun.file(join(spoolDir(dir), n)).text()),
    );
    const joined = texts.join("\n");
    expect(joined).not.toContain("SecretAgyPass99");
    expect(joined).not.toContain("k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2");
    expect(joined).not.toContain("internal thought text");
    expect(joined).toContain("x.exposure_kinds");
    expect(joined).toContain("cli_basic_auth");
    expect(joined).toContain("prefixed_key");
    expect(joined).toContain("root-conv-0");
  });

  test("offline doctor passes runtime, spool, and scrubber canary", async () => {
    const cfg = makeConfig(makeTempDir());
    const report = await runDoctor(cfg, { checkNetwork: false });
    expect(report.passed).toBe(true);
    expect(
      report.checks.find((c) => c.name === "scrubber_canary")?.status,
    ).toBe("pass");
  });

  test("quarantines direct batches on partialSuccess rejectedSpans, rejectedDataPoints, and protobuf rejections", async () => {
    expect(
      hasPartialSuccessRejections(
        Buffer.from('{"partialSuccess":{"rejectedSpans":"1"}}'),
        "application/json",
      ),
    ).toBe("rejected");
    expect(
      hasPartialSuccessRejections(
        Buffer.from('{"partialSuccess":{"rejectedDataPoints":2}}'),
        "application/json",
      ),
    ).toBe("rejected");
    // ExportLogsServiceResponse { partial_success (1, len=2): { rejected_log_records (1, varint=3) } }
    expect(
      hasPartialSuccessRejections(
        Buffer.from([0x0a, 0x02, 0x08, 0x03]),
        "application/x-protobuf",
      ),
    ).toBe("rejected");
    expect(
      hasPartialSuccessRejections(
        Buffer.from([0x0a, 0x02, 0x08, 0x00]),
        "application/x-protobuf",
      ),
    ).toBe("none");

    const dir = makeTempDir();
    const cfg = makeConfig(dir, { mode: "direct_otlp" });
    writeSpoolItem(cfg, "otlp_traces", {
      content_type: "application/json",
      body_base64: Buffer.from('{"resourceSpans":[]}').toString("base64"),
    });
    const out = await flushSpool(cfg, {
      poster: async () => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from('{"partialSuccess":{"rejectedSpans":"1"}}'),
      }),
    });
    expect(out.rejected).toBe(1);
    expect(getSpoolSummary(dir).rejected).toBe(1);
  });

  test("OMP activity extension routes before_agent_start prompt through direct edge module", async () => {
    const dir = makeTempDir();
    const fakeRelay = join(dir, "fake-relay.mjs");
    const calls: Array<{ session: string; prompt: string }> = [];
    let resolvePromptCall!: () => void;
    const promptCalled = new Promise<void>((resolve) => {
      resolvePromptCall = resolve;
    });
    writeFileSync(
      fakeRelay,
      `export function emitOmpEventDirect() { return 1; }\n` +
        `export function emitOmpPromptDirect(session, prompt) {\n` +
        `  globalThis.__ompPromptCalls.push({ session, prompt });\n` +
        `  globalThis.__ompPromptResolve?.();\n` +
        `  return true;\n` +
        `}\n`,
      "utf8",
    );
    const globals = globalThis as Record<string, unknown>;
    globals["__ompPromptCalls"] = calls;
    globals["__ompPromptResolve"] = resolvePromptCall;
    const prevRelay = process.env["AGENT_INTROSPECTION_RELAY"];
    process.env["AGENT_INTROSPECTION_RELAY"] = fakeRelay;
    try {
      const activityModuleUrl = new URL(
        "../../packages/host/runtime/omp/activity.ts",
        import.meta.url,
      );
      activityModuleUrl.searchParams.set("case", "omp-before-agent-start");
      const { default: registerOmpActivityHooks } = (await import(
        activityModuleUrl.href
      )) as {
        default: (api: {
          on(
            event: string,
            handler: (
              event: Record<string, unknown>,
              ctx: Record<string, unknown>,
            ) => void,
          ): void;
        }) => void;
      };
      const handlers = new Map<
        string,
        (event: Record<string, unknown>, ctx: Record<string, unknown>) => void
      >();
      registerOmpActivityHooks({
        on(
          event: string,
          handler: (
            event: Record<string, unknown>,
            ctx: Record<string, unknown>,
          ) => void,
        ) {
          handlers.set(event, handler);
        },
      });
      handlers.get("before_agent_start")?.(
        { prompt: "offline spooled prompt" },
        { sessionManager: { getSessionId: () => "omp-prompt-sess-1" } },
      );
      await promptCalled;
      expect(calls).toEqual([
        { session: "omp-prompt-sess-1", prompt: "offline spooled prompt" },
      ]);
    } finally {
      if (prevRelay === undefined)
        delete process.env["AGENT_INTROSPECTION_RELAY"];
      else process.env["AGENT_INTROSPECTION_RELAY"] = prevRelay;
      delete globals["__ompPromptCalls"];
      delete globals["__ompPromptResolve"];
    }
  });

  test("bounds ingest batches by serialized bytes, splits on 413, and quarantines individually oversized items", async () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, { mode: "gateway" });
    writeSpoolItem(cfg, "hook_event", { seq: 1, pad: "a".repeat(300) });
    writeSpoolItem(cfg, "hook_event", { seq: 2, pad: "b".repeat(300) });
    writeSpoolItem(cfg, "hook_event", { seq: 3, pad: "c".repeat(300) });
    writeSpoolItem(cfg, "hook_event", { seq: 4, pad: "d".repeat(2500) });

    const seenBatchSizes: number[] = [];
    const out = await flushSpool(cfg, {
      maxBatchBytes: 1200,
      maxSingleItemBytes: 1800,
      poster: async (opts) => {
        const doc = JSON.parse(opts.body.toString("utf8")) as {
          items: unknown[];
        };
        seenBatchSizes.push(doc.items.length);
        if (doc.items.length > 1) {
          return { status: 413, headers: {}, body: Buffer.from("{}") };
        }
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from('{"partialSuccess":{}}'),
        };
      },
    });
    expect(out.sent).toBe(3);
    expect(out.rejected).toBe(1);
    expect(getSpoolSummary(dir).pending).toBe(0);
    expect(getSpoolSummary(dir).rejected).toBe(1);
    expect(seenBatchSizes.some((n) => n === 1)).toBe(true);
  });

  test("enforceRingBuffer bounds spool/rejected by age and size, evicting rejected files before pending items", () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, {
      spoolMaxBytes: 1500,
      spoolMaxAgeSeconds: 60,
    });
    const now = FIXED_TEST_EPOCH_MS;
    const expiredPath = quarantineSpoolItem(
      cfg,
      "hook_event",
      { id: "old-rej", pad: "x".repeat(400) },
      now - 10_000,
    );
    setFileMtimeMs(expiredPath, now - 120_000);

    const rej1 = quarantineSpoolItem(
      cfg,
      "hook_event",
      { id: "rej-1", pad: "a".repeat(600) },
      now - 3000,
    );
    setFileMtimeMs(rej1, now - 3000);
    const rej2 = quarantineSpoolItem(
      cfg,
      "hook_event",
      { id: "rej-2", pad: "b".repeat(600) },
      now - 2000,
    );
    setFileMtimeMs(rej2, now - 2000);
    const pendingKeep = writeSpoolItem(
      cfg,
      "hook_event",
      { id: "pending-keep", pad: "p".repeat(600) },
      now - 1000,
    );
    setFileMtimeMs(pendingKeep, now - 1000);

    const evicted = enforceRingBuffer(cfg, now);
    expect(evicted).toBeGreaterThanOrEqual(1);
    expect(existsSync(expiredPath)).toBe(false);
    const summary = getSpoolSummary(dir, now);
    expect(summary.pending).toBe(1);
    expect(summary.rejected).toBeLessThanOrEqual(1);
  });

  test("runDoctor warns on fresh error backlog and fails on stuck error backlog", async () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir);
    const itemPath = writeSpoolItem(
      cfg,
      "hook_event",
      { event_id: "e1" },
      FIXED_TEST_EPOCH_MS,
    );
    setFileMtimeMs(itemPath, FIXED_TEST_EPOCH_MS);
    writeFileSync(
      join(cfg.stateDir, "spool-state.json"),
      JSON.stringify({
        sent_total: {},
        last_error_class: "http_502",
        last_flush_ts: "",
      }),
    );

    const warnRep = await runDoctor(cfg, {
      checkNetwork: false,
      nowMs: FIXED_TEST_EPOCH_MS,
    });
    const warnSpool = warnRep.checks.find((c) => c.name === "spool");
    expect(warnSpool?.status).toBe("warn");
    expect(warnSpool?.detail).toContain("last_error=http_502");

    const failRep = await runDoctor(cfg, {
      checkNetwork: false,
      nowMs: FIXED_TEST_EPOCH_MS + 600_000,
    });
    const failSpool = failRep.checks.find((c) => c.name === "spool");
    expect(failRep.passed).toBe(false);
    expect(failSpool?.status).toBe("fail");
    expect(failSpool?.detail).toContain("oldest_pending=600s");
    expect(failSpool?.detail).toContain("last_error=http_502");
  });
});
