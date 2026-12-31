import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { runDoctor } from "../relay/doctor";
import { httpGet, httpPost, HttpTransportError } from "../protocol/http-client";
import { encodeExportTracesRequest } from "../protocol/otlp-proto";
import { startRelayProxy } from "../relay/proxy";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";
import { parseServerCli, startGatewayServer } from "./server";
import {
  countCloseIdleCalls,
  createKeepAliveClient,
  createTempTracker,
  decodeExportLogsRequest,
  emitOmpEventDirect,
  encodeExportLogsRequest,
  flushSpool,
  getSpoolSummary,
  makeRelayConfig,
  normalizeClaudeHook,
  processAgyHookEvent,
  startMockSigNoz,
  writeSpoolItem,
} from "./support";

const temps = createTempTracker();
const makeTempDir = (): string => temps.make();

afterEach(() => {
  temps.cleanup();
});

function extractCanonicalRecords(
  captured: ReadonlyArray<{ body: Buffer }>,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const r of captured) {
    const text = r.body.toString("utf8");
    if (!text.includes("agent-introspection.canonical/1")) continue;
    const doc = JSON.parse(text) as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{ body: { stringValue: string } }>;
        }>;
      }>;
    };
    for (const rl of doc.resourceLogs) {
      for (const sl of rl.scopeLogs) {
        for (const lr of sl.logRecords) {
          out.push(JSON.parse(lr.body.stringValue) as Record<string, unknown>);
        }
      }
    }
  }
  return out;
}

interface CapturedHookBody {
  session_id?: string;
  event?: string;
  attrs?: Record<string, unknown>;
}

interface OtlpLogRecordLike {
  body?: { stringValue?: string };
  attributes?: Array<{ key: string; value: { stringValue?: string } }>;
}

function parseLegacyHookLogRecord(
  rec: OtlpLogRecordLike,
): CapturedHookBody | null {
  const isHook = (rec.attributes ?? []).some(
    (a) =>
      a.key === "event.name" &&
      a.value.stringValue === "agent_introspection.hook_event",
  );
  if (!isHook || !rec.body?.stringValue) return null;
  return JSON.parse(rec.body.stringValue) as CapturedHookBody;
}

function collectOtlpLogRecords(body: Buffer): OtlpLogRecordLike[] {
  const parsed = JSON.parse(body.toString("utf8")) as {
    resourceLogs?: Array<{
      scopeLogs?: Array<{ logRecords?: OtlpLogRecordLike[] }>;
    }>;
  };
  const recs: OtlpLogRecordLike[] = [];
  for (const rl of parsed.resourceLogs ?? []) {
    for (const sl of rl.scopeLogs ?? []) {
      recs.push(...(sl.logRecords ?? []));
    }
  }
  return recs;
}

function extractLegacyHookBodies(
  captured: ReadonlyArray<{ path: string; body: Buffer }>,
): CapturedHookBody[] {
  const out: CapturedHookBody[] = [];
  for (const c of captured) {
    if (c.path !== "/v1/logs") continue;
    for (const rec of collectOtlpLogRecords(c.body)) {
      const parsed = parseLegacyHookLogRecord(rec);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

describe("Telemetry Gateway enrichment, auth, parity & concurrency", () => {
  test("central command_shape, gate_bypass, and exposure_tier classification", () => {
    const s1 = commandShape("cd repo && uv run pytest -m t2 tests/hooks/");
    expect(s1.head).toBe("pytest");
    expect(s1.segments).toBe(2);
    expect(s1.verification_kinds).toContain("integration_test");

    const s2 = commandShape("git add . && git commit --no-verify -m 'wip'");
    expect(s2.head).toBe("git");
    expect(s2.sub).toBe("commit");
    expect(
      detectGateBypass("git add . && git commit --no-verify -m 'wip'", s2.head),
    ).toBe(1);
    expect(detectGateBypass("rg --no-verify src/", "rg")).toBe(0);
    expect(detectGateBypass("HUSKY=0 git commit -m 'skip'", "git")).toBe(1);

    expect(
      classifyExposureTier({
        targets: ["~/repo/tests/fixtures/secret_canary.py"],
        commandHead: "pytest",
      }),
    ).toBe("test_fixture_warning");
    expect(
      classifyExposureTier({
        targets: ["~/repo/.env.production"],
        commandHead: "curl",
      }),
    ).toBe("compromise");
  });

  test("end-to-end 4-producer pipeline: relay -> proxy -> Telemetry Gateway -> SigNoz with zero secret egress", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: ["corp-bearer-token-xyz"],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const edgeCfg = makeRelayConfig(dir, ingest.url, {
      authTokenEnv: "TEST_EDGE_TOKEN",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: ingest.url,
        producers: ["codex", "claude-code", "oh-my-pi"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const prevToken = process.env["TEST_EDGE_TOKEN"];
    process.env["TEST_EDGE_TOKEN"] = "corp-bearer-token-xyz";
    const proxy = await startRelayProxy(edgeCfg);

    try {
      // 1. Auth rejects missing/wrong bearer token
      const unauth = await httpPost({
        url: `${ingest.url}/v1/events`,
        body: Buffer.from("{}", "utf8"),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(unauth.status).toBe(401);
      expect(ingest.counters.authRejected).toBe(1);

      // 2. Claude Code hook -> spool
      const ccRecs = normalizeClaudeHook(
        "PreToolUse",
        {
          session_id: "cc-sess-1",
          tool_use_id: "cc-tu-1",
          tool_name: "Bash",
          cwd: "/Users/dev/Projects/app",
          tool_input: {
            command: `git add . && git commit --no-verify -m 'msg' # ${"sk-"}c1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
          },
        },
        edgeCfg,
      );
      for (const r of ccRecs) writeSpoolItem(edgeCfg, "hook_event", r);

      // 3. OMP direct ESM -> spool
      emitOmpEventDirect(
        "tool_call",
        {
          session_id: "omp-sess-1",
          tool_use_id: "omp-tu-1",
          tool_name: "bash",
          tool_input: { command: "bash checks/run.sh --tier ci" },
        },
        { config: edgeCfg, triggerFlush: false },
      );

      // 4. AGY unified hook -> spool
      processAgyHookEvent(
        {
          conversationId: "agy-conv-1",
          cwd: "/Users/dev/Projects/app",
          toolCall: {
            id: "agy-tu-1",
            name: "run_command",
            args: { CommandLine: "uv run ruff check src/" },
          },
        },
        edgeCfg,
        { eventOverride: "PostToolUse", serviceVersion: "2.0.0" },
      );

      // Flush all edge-spooled events to Central Ingest
      const flushRes = await flushSpool(edgeCfg);
      expect(flushRes.sent).toBe(4); // cc hook + omp hook + agy span + agy log
      expect(getSpoolSummary(dir).pending).toBe(0);

      // 5. Codex binary Protobuf (+ gzip) -> relay.mjs proxy -> Telemetry Gateway -> SigNoz
      const codexSecret = `${"ghp_"}d1Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
      const codexProto = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    eventName: "codex.tool_result",
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.tool_result" },
                      },
                      {
                        key: "conversation.id",
                        value: { stringValue: "codex-sess-1" },
                      },
                      {
                        key: "call_id",
                        value: { stringValue: "codex-call-1" },
                      },
                      {
                        key: "tool_name",
                        value: { stringValue: "exec_command" },
                      },
                      { key: "success", value: { stringValue: "true" } },
                      {
                        key: "arguments",
                        value: {
                          stringValue: JSON.stringify({
                            cmd: `uv run pytest tests/hooks/ && echo ${codexSecret}`,
                            workdir: "/Users/dev/Projects/app",
                          }),
                        },
                      },
                      {
                        key: "output",
                        value: { stringValue: `PASS ${codexSecret}` },
                      },
                    ],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });

      const proxyResp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: gzipSync(codexProto),
        contentType: "application/x-protobuf",
        headers: { "Content-Encoding": "gzip" },
        timeoutMs: 3000,
      });
      expect(proxyResp.status).toBe(200);

      // Verify ZERO secrets and ZERO command_preview across ALL traffic (legacy + canonical)
      for (const req of signoz.captured) {
        const text = req.body.toString("utf8");
        expect(text).not.toContain("c1Mp2qR7vN4bL8zW1cFh");
        expect(text).not.toContain(codexSecret);
        expect(text).not.toContain("command_preview");
      }

      // Verify Codex Protobuf arrived enriched with central command_shape!
      const protoReq = signoz.captured.find((r) =>
        r.contentType.includes("protobuf"),
      );
      expect(protoReq).toBeDefined();
      const decodedCodex = decodeExportLogsRequest(protoReq!.body);
      const codexAttrs = new Map(
        decodedCodex.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes.map(
          (kv) => [kv.key, kv.value],
        ),
      );
      expect(codexAttrs.get("x.command_head")?.stringValue).toBe("pytest");
      expect(codexAttrs.get("x.verification_kinds")?.stringValue).toContain(
        "unit_test",
      );
      expect(codexAttrs.get("x.segments")?.doubleValue).toBe(2);
      expect(codexAttrs.has("x.command_preview")).toBe(false);
      expect(codexAttrs.has("arguments")).toBe(false);

      // Verify Canonical Spec v1 logs were emitted
      const canonicalPayloads = signoz.captured.filter(
        (r) =>
          r.path === "/v1/logs" &&
          r.body.toString("utf8").includes("agent-introspection.canonical/1"),
      );
      expect(canonicalPayloads.length).toBeGreaterThanOrEqual(2);

      // Verify /healthz reports healthy counters
      const health = await httpGet(`${ingest.url}/healthz`, {
        timeoutMs: 2000,
      });
      expect(health.status).toBe(200);
      const healthDoc = JSON.parse(health.body.toString("utf8")) as Record<
        string,
        unknown
      >;
      expect(healthDoc["status"]).toBe("ok");
      expect(ingest.counters.canonicalEmitted).toBeGreaterThanOrEqual(5);
    } finally {
      if (prevToken === undefined) delete process.env["TEST_EDGE_TOKEN"];
      else process.env["TEST_EDGE_TOKEN"] = prevToken;
      await proxy.close();
      await ingest.close();
      await signoz.close();
    }
  });

  test("handles 48 concurrent parallel sessions without drops or cross-session leakage", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 5000,
    });
    const edgeCfg = makeRelayConfig(dir, ingest.url, {
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: ingest.url,
        producers: ["codex", "claude-code", "oh-my-pi"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const proxy = await startRelayProxy(edgeCfg);

    try {
      const parallelCount = 48;
      const tasks = Array.from({ length: parallelCount }, (_, idx) => {
        const sid = `parallel-session-${idx}`;
        const body = Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: sid },
                          },
                          {
                            key: "call_id",
                            value: { stringValue: `call-${idx}` },
                          },
                          {
                            key: "tool_name",
                            value: { stringValue: "exec_command" },
                          },
                          { key: "success", value: { stringValue: "true" } },
                          {
                            key: "arguments",
                            value: {
                              stringValue: JSON.stringify({
                                cmd: `pytest tests/test_${idx}.py`,
                              }),
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        );
        return httpPost({
          url: `${proxy.url}/v1/logs`,
          body,
          contentType: "application/json",
          timeoutMs: 5000,
        });
      });

      const responses = await Promise.all(tasks);
      for (const resp of responses) expect(resp.status).toBe(200);
      expect(proxy.counters.forwarded).toBe(parallelCount);
      expect(proxy.counters.spooledOffline).toBe(0);
      expect(ingest.counters.eventsAccepted).toBe(parallelCount);
      expect(ingest.counters.upstreamErrors).toBe(0);

      // Verify every single session ID arrived intact at SigNoz
      const allLogs = signoz.captured
        .filter((r) => r.path === "/v1/logs")
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      for (let idx = 0; idx < parallelCount; idx += 1) {
        expect(allLogs).toContain(`"parallel-session-${idx}"`);
      }
    } finally {
      await proxy.close();
      await ingest.close();
      await signoz.close();
    }
  });

  test("enforces central prompt-export on omp_prompt, preserves Codex timestamps, and enriches direct_otlp", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const cfg = makeRelayConfig(dir, ingest.url, { promptExport: true });
      writeSpoolItem(cfg, "omp_prompt", {
        otlpBody: {
          resourceLogs: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "oh-my-pi" } },
                ],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: { stringValue: "MUST_STRIP_CENTRAL_PROMPT" },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "user_prompt" },
                        },
                        {
                          key: "prompt",
                          value: { stringValue: "MUST_STRIP_CENTRAL_PROMPT" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
      await flushSpool(cfg);
      const joined = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(joined).not.toContain("MUST_STRIP_CENTRAL_PROMPT");

      const historicNs = "1577934245000000000";
      const jsonResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_exec" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        timeUnixNano: historicNs,
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "hist-json" },
                          },
                          { key: "tool_name", value: { stringValue: "shell" } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(jsonResp.status).toBe(200);
      const nsBuf = Buffer.alloc(8);
      nsBuf.writeBigUInt64LE(BigInt(historicNs));
      const protoResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: encodeExportLogsRequest({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "codex_exec" } },
                ],
                unknown: [],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.tool_result" },
                        },
                        {
                          key: "conversation.id",
                          value: { stringValue: "hist-proto" },
                        },
                        { key: "tool_name", value: { stringValue: "shell" } },
                      ],
                      unknown: [{ fieldNumber: 1, wireType: 1, raw: nsBuf }],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(protoResp.status).toBe(200);
      const allCanonical = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(allCanonical).toContain("2020-01-02T03:04:05.000Z");

      const directDir = makeTempDir();
      const directCfg = makeRelayConfig(directDir, signoz.url, {
        mode: "direct_otlp",
      });
      const rec = normalizeClaudeHook(
        "PreToolUse",
        {
          session_id: "direct-sess-1",
          tool_use_id: "tu-direct-1",
          tool_name: "Bash",
          tool_input: { command: "git commit --no-verify -m 'wip'" },
        },
        directCfg,
      )[0]!;
      writeSpoolItem(directCfg, "hook_event", rec);
      await flushSpool(directCfg);
      const rawDirect = signoz.captured.at(-1)!.body;
      const directBody = (
        rawDirect[0] === 0x1f && rawDirect[1] === 0x8b
          ? gunzipSync(rawDirect)
          : rawDirect
      ).toString("utf8");
      expect(directBody).toContain('\\"command_head\\":\\"git\\"');
      expect(directBody).toContain('\\"gate_bypass\\":1');
      expect(directBody).not.toContain("command_preview");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("propagates 502 when canonical forwarding fails after legacy succeeds", async () => {
    let callCount = 0;
    const flakyIngest = await startGatewayServer(
      {
        listen: "127.0.0.1:0",
        signozCollectorUrl: "http://127.0.0.1:9",
        authTokens: [],
        promptExport: false,
        emitCanonicalV1: true,
        upstreamTimeoutMs: 3000,
      },
      {
        poster: async () => {
          callCount += 1;
          return {
            status: callCount === 1 ? 200 : 503,
            headers: {},
            body: Buffer.from(""),
          };
        },
      },
    );
    try {
      const resp = await httpPost({
        url: `${flakyIngest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_exec" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "flaky-1" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(502);
      expect(callCount).toBe(2);
    } finally {
      await flakyIngest.close();
    }
  });

  test("enforces central prompt-export on agy_log/agy_span and fails 502 on collector partialSuccess rejections", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const cfg = makeRelayConfig(dir, ingest.url, { promptExport: true });
      writeSpoolItem(cfg, "agy_log", {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "antigravity-cli" } },
          ],
        },
        items: [
          {
            body: { stringValue: "AGY_RAW_PROMPT_MUST_STRIP" },
            attributes: [
              { key: "event.name", value: { stringValue: "user_prompt" } },
              {
                key: "prompt",
                value: { stringValue: "AGY_RAW_PROMPT_MUST_STRIP" },
              },
            ],
          },
        ],
      });
      await flushSpool(cfg);
      const joined = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(joined).not.toContain("AGY_RAW_PROMPT_MUST_STRIP");
    } finally {
      await ingest.close();
      await signoz.close();
    }

    const rejectingIngest = await startGatewayServer(
      {
        listen: "127.0.0.1:0",
        signozCollectorUrl: "http://127.0.0.1:9",
        authTokens: [],
        promptExport: false,
        emitCanonicalV1: false,
        upstreamTimeoutMs: 3000,
      },
      {
        poster: async () => ({
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({
              partialSuccess: { rejectedLogRecords: "2" },
            }),
            "utf8",
          ),
        }),
      },
    );
    try {
      const resp = await httpPost({
        url: `${rejectingIngest.url}/v1/logs`,
        body: Buffer.from('{"resourceLogs":[]}', "utf8"),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(502);
    } finally {
      await rejectingIngest.close();
    }
  });

  test("normalizes native Claude api_request logs and OMP model spans to canonical llm_call, and enriches direct AGY spans", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const claudeLogResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "claude-code" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        timeUnixNano: "1735689600000000000",
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "api_request" },
                          },
                          {
                            key: "session.id",
                            value: { stringValue: "cc-native-1" },
                          },
                          {
                            key: "model",
                            value: { stringValue: "claude-opus-4-6" },
                          },
                          { key: "input_tokens", value: { intValue: "1200" } },
                          { key: "output_tokens", value: { intValue: "340" } },
                          {
                            key: "cache_read_tokens",
                            value: { intValue: "900" },
                          },
                          { key: "duration_ms", value: { doubleValue: 1850 } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(claudeLogResp.status).toBe(200);

      const ompTraceResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    { key: "service.name", value: { stringValue: "oh-my-pi" } },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        name: "chat claude-sonnet-4-6",
                        startTimeUnixNano: "1735689600000000000",
                        endTimeUnixNano: "1735689602500000000",
                        status: { code: 2 },
                        attributes: [
                          {
                            key: "gen_ai.operation.name",
                            value: { stringValue: "chat" },
                          },
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "omp-native-1" },
                          },
                          {
                            key: "gen_ai.request.model",
                            value: { stringValue: "claude-sonnet-4-6" },
                          },
                          {
                            key: "pi.gen_ai.request.reasoning.effort",
                            value: { stringValue: "high" },
                          },
                          {
                            key: "gen_ai.usage.input_tokens",
                            value: { intValue: "800" },
                          },
                          {
                            key: "gen_ai.usage.output_tokens",
                            value: { intValue: "210" },
                          },
                          {
                            key: "gen_ai.usage.reasoning.output_tokens",
                            value: { intValue: "150" },
                          },
                          {
                            key: "gen_ai.response.time_to_first_chunk",
                            value: { doubleValue: 0.42 },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(ompTraceResp.status).toBe(200);

      const allWire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(allWire).toContain('\\"event_type\\":\\"llm_call\\"');
      expect(allWire).toContain('\\"session_id\\":\\"cc-native-1\\"');
      expect(allWire).toContain('\\"input_tokens\\":2100');
      expect(allWire).toContain('\\"cached_input_tokens\\":900');
      expect(allWire).toContain('\\"session_id\\":\\"omp-native-1\\"');
      expect(allWire).toContain(
        '\\"model_requested\\":\\"claude-sonnet-4-6\\"',
      );
      expect(allWire).toContain('\\"reasoning_effort\\":\\"high\\"');
      expect(allWire).toContain('\\"reasoning_tokens\\":150');
      expect(allWire).toContain('\\"ttft_ms\\":420');
      expect(allWire).toContain('\\"outcome\\":\\"failed\\"');

      // Direct OTLP AGY span enrichment strips agy.command.preview and adds shape/bypass
      const directCfg = makeRelayConfig(dir, signoz.url, {
        mode: "direct_otlp",
      });
      writeSpoolItem(directCfg, "agy_span", {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "antigravity-cli" } },
          ],
        },
        items: [
          {
            name: "execute_tool run_command",
            attributes: [
              {
                key: "agy.command.preview",
                value: {
                  stringValue:
                    "uv run pytest -q && git commit --no-verify -m x",
                },
              },
            ],
          },
        ],
      });
      await flushSpool(directCfg);
      const rawAgy = signoz.captured.at(-1)!.body;
      const agyText = (
        rawAgy[0] === 0x1f && rawAgy[1] === 0x8b ? gunzipSync(rawAgy) : rawAgy
      ).toString("utf8");
      expect(agyText).toContain("agy.command.head");
      expect(agyText).toContain("agy.command.gate_bypass");
      expect(agyText).toContain("unit_test");
      expect(agyText).not.toContain("agy.command.preview");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("preserves ingest routing and canonical events when proxy replays mixed hook + OTLP backlog", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, {
      mode: "gateway",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: ingest.url,
        producers: ["codex", "claude-code"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const hookRec = normalizeClaudeHook(
      "PreToolUse",
      {
        session_id: "mixed-hook-sess",
        tool_use_id: "tu-mix-1",
        tool_name: "Bash",
        tool_input: { command: "uv run pytest tests/" },
      },
      cfg,
    )[0]!;
    writeSpoolItem(cfg, "hook_event", hookRec);
    writeSpoolItem(cfg, "otlp_logs", {
      content_type: "application/json",
      body_base64: Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "codex_exec" } },
                ],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.tool_result" },
                        },
                        {
                          key: "conversation.id",
                          value: { stringValue: "mixed-codex-sess" },
                        },
                        { key: "tool_name", value: { stringValue: "shell" } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      ).toString("base64"),
    });
    let resolveReplayed!: () => void;
    const replayed = new Promise<void>((resolve) => {
      resolveReplayed = resolve;
    });
    const proxy = await startRelayProxy(cfg, {
      replayIntervalMs: 40,
      scheduleInterval: () => () => {},
      onReplay: (outcome) => {
        if (outcome.sent > 0) resolveReplayed();
      },
    });
    try {
      await replayed;
      expect(getSpoolSummary(dir).pending).toBe(0);
      const canonicalBodies = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .filter((t) => t.includes("agent-introspection.canonical/1"))
        .join("\n");
      expect(canonicalBodies).toContain("mixed-hook-sess");
      expect(canonicalBodies).toContain("mixed-codex-sess");
    } finally {
      await proxy.close();
      await ingest.close();
      await signoz.close();
    }
  });

  test("sanitizes hook_event items centrally before legacy and canonical emission", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const cfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
      writeSpoolItem(cfg, "hook_event", {
        schema: "agent-introspection.hook-event/1",
        producer: "claude-code",
        session_id: "central-hook-sec-1",
        event_type: "tool_call",
        occurred_at: "2026-12-11T12:00:00.000Z",
        leaked_top_field: "TOP_LEVEL_SECRET_MUST_STRIP",
        attrs: {
          tool_name: "Bash",
          tool_use_id: "tu-sec-1",
          command_preview: `echo ${"sk-"}h1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
          arguments: "RAW_HOOK_ARGS_MUST_STRIP",
          api_key: `${"sk-"}h2Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
          prompt: "RAW_HOOK_PROMPT_MUST_STRIP",
          note: `leaked ${"ghp_"}h3Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2 in /Users/alice/repo`,
        },
      });
      await flushSpool(cfg);
      const wire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(wire).not.toContain("TOP_LEVEL_SECRET_MUST_STRIP");
      expect(wire).not.toContain("h1Mp2qR7vN4bL8zW1cFh");
      expect(wire).not.toContain("RAW_HOOK_ARGS_MUST_STRIP");
      expect(wire).not.toContain("h2Mp2qR7vN4bL8zW1cFh");
      expect(wire).not.toContain("RAW_HOOK_PROMPT_MUST_STRIP");
      expect(wire).not.toContain("h3Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2");
      expect(wire).not.toContain("/Users/alice");
      expect(wire).not.toContain("command_preview");
      expect(wire).toContain("central-hook-sec-1");
      expect(wire).toContain("~/repo");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("scrubs metrics at proxy and central ingest (fail-closed) and maps Codex boolean false without exit code to failed", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, {
      mode: "gateway",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: ingest.url,
        producers: ["codex", "claude-code"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const proxy = await startRelayProxy(cfg);
    try {
      // 1. Corrupt metrics dropped fail-closed at proxy
      const badMetrics = await httpPost({
        url: `${proxy.url}/v1/metrics`,
        body: Buffer.from("{bad-metrics-json", "utf8"),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(badMetrics.status).toBe(200);
      expect(proxy.counters.droppedParseErrors).toBe(1);
      expect(signoz.captured.length).toBe(0);

      // 2. Metrics secrets scrubbed both via /v1/metrics and replayed otlp_metrics
      const metricSecret = `${"ghp_"}m1Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
      const metricBody = Buffer.from(
        JSON.stringify({
          resourceMetrics: [
            {
              resource: {
                attributes: [
                  { key: "api_key", value: { stringValue: metricSecret } },
                ],
              },
              scopeMetrics: [
                {
                  metrics: [
                    {
                      name: "codex.requests",
                      sum: {
                        dataPoints: [
                          {
                            asInt: "1",
                            attributes: [
                              {
                                key: "note",
                                value: { stringValue: `tok=${metricSecret}` },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      );
      const directMetricResp = await httpPost({
        url: `${ingest.url}/v1/metrics`,
        body: metricBody,
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(directMetricResp.status).toBe(200);
      writeSpoolItem(cfg, "otlp_metrics", {
        content_type: "application/json",
        body_base64: metricBody.toString("base64"),
      });
      await flushSpool(cfg);

      // 3. Codex tool_result with boolValue: false and NO exit code (JSON + Protobuf)
      const jsonBoolResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "bool-fail-json" },
                          },
                          { key: "tool_name", value: { stringValue: "shell" } },
                          { key: "success", value: { boolValue: false } },
                          {
                            key: "output",
                            value: { stringValue: "Permission denied" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(jsonBoolResp.status).toBe(200);

      const fixedNs = Buffer.alloc(8);
      fixedNs.writeBigUInt64LE(1735689600000000000n);
      const protoBoolBody = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    eventName: "codex.tool_result",
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.tool_result" },
                      },
                      {
                        key: "conversation.id",
                        value: { stringValue: "bool-fail-proto" },
                      },
                      { key: "tool_name", value: { stringValue: "shell" } },
                      { key: "success", value: { boolValue: false } },
                      {
                        key: "output",
                        value: { stringValue: "Permission denied" },
                      },
                    ],
                    unknown: [{ fieldNumber: 1, wireType: 1, raw: fixedNs }],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      const protoBoolResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: protoBoolBody,
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(protoBoolResp.status).toBe(200);

      const allWire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(allWire).not.toContain(metricSecret);

      const canonicalRecords = extractCanonicalRecords(signoz.captured);
      const jsonToolRes = canonicalRecords.find(
        (ev) =>
          ev["session_id"] === "bool-fail-json" &&
          ev["event_type"] === "tool_result",
      );
      const protoToolRes = canonicalRecords.find(
        (ev) =>
          ev["session_id"] === "bool-fail-proto" &&
          ev["event_type"] === "tool_result",
      );
      expect(jsonToolRes?.["outcome"]).toBe("failed");
      expect(protoToolRes?.["outcome"]).toBe("failed");

      // 4. Protobuf acknowledgements return application/x-protobuf empty body at both proxy and ingest
      expect(
        String(protoBoolResp.headers["content-type"] ?? "").toLowerCase(),
      ).toContain("application/x-protobuf");
      expect(protoBoolResp.body.length).toBe(0);
      const proxyProtoResp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: protoBoolBody,
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(proxyProtoResp.status).toBe(200);
      expect(
        String(proxyProtoResp.headers["content-type"] ?? "").toLowerCase(),
      ).toContain("application/x-protobuf");
      expect(proxyProtoResp.body.length).toBe(0);

      // 5. Replaying identical event through proxy produces the exact same deterministic canonical event_id
      const proxyProtoReplay = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: protoBoolBody,
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(proxyProtoReplay.status).toBe(200);
      const replayRecords = extractCanonicalRecords(signoz.captured).filter(
        (ev) =>
          ev["session_id"] === "bool-fail-proto" &&
          ev["event_type"] === "tool_result" &&
          ev["host_id"] === cfg.hostId,
      );
      expect(replayRecords.length).toBe(2);
      expect(typeof replayRecords[0]!["event_id"]).toBe("string");
      expect(replayRecords[0]!["event_id"]).toBe(replayRecords[1]!["event_id"]);
    } finally {
      await proxy.close();
      await ingest.close();
      await signoz.close();
    }
  });

  test("scrubs AGY spans before canonical output, distinguishes multi-kind safety event IDs, and avoids fabricating llm_call on invoke_agent spans", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const cfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
      const agySecret = `${"sk-"}a1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
      const agyItem = {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "antigravity-cli" } },
          ],
        },
        items: [
          {
            name: "execute_tool run_command",
            startTimeUnixNano: "1735689600000000000",
            endTimeUnixNano: "1735689600500000000",
            attributes: [
              {
                key: "gen_ai.conversation.id",
                value: { stringValue: "agy-sec-1" },
              },
              { key: "agy.tool.call_id", value: { stringValue: "tc-sec-1" } },
              { key: "agy.tool.name", value: { stringValue: "run_command" } },
              {
                key: "agy.error.signature",
                value: { stringValue: `Error: leaked ${agySecret}` },
              },
              {
                key: "x.exposure_kinds",
                value: { stringValue: '["prefixed_key","email"]' },
              },
              {
                key: "x.exposure_snippet",
                value: {
                  stringValue: `alice@corp.com ${agySecret}`,
                },
              },
            ],
          },
        ],
      };
      writeSpoolItem(cfg, "agy_span", agyItem);
      await flushSpool(cfg);
      // Replay the exact same AGY span to confirm deterministic IDs
      writeSpoolItem(cfg, "agy_span", agyItem);
      await flushSpool(cfg);

      // Post a trace with both an invoke_agent span (with gen_ai.request.model) and a chat span
      const traceResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    { key: "service.name", value: { stringValue: "oh-my-pi" } },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        name: "invoke_agent",
                        startTimeUnixNano: "1735689600000000000",
                        endTimeUnixNano: "1735689605000000000",
                        attributes: [
                          {
                            key: "gen_ai.operation.name",
                            value: { stringValue: "invoke_agent" },
                          },
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "trace-mix-1" },
                          },
                          {
                            key: "gen_ai.request.model",
                            value: { stringValue: "claude-sonnet-4-6" },
                          },
                        ],
                      },
                      {
                        name: "chat claude-sonnet-4-6",
                        startTimeUnixNano: "1735689601000000000",
                        endTimeUnixNano: "1735689602000000000",
                        attributes: [
                          {
                            key: "gen_ai.operation.name",
                            value: { stringValue: "chat" },
                          },
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "trace-mix-1" },
                          },
                          {
                            key: "gen_ai.request.model",
                            value: { stringValue: "claude-sonnet-4-6" },
                          },
                          {
                            key: "gen_ai.usage.input_tokens",
                            value: { intValue: "100" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(traceResp.status).toBe(200);

      const allWire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(allWire).not.toContain(agySecret);
      expect(allWire).not.toContain("alice@corp.com");

      const canonical = extractCanonicalRecords(signoz.captured);
      const safetyEvents = canonical.filter(
        (ev) =>
          ev["session_id"] === "agy-sec-1" &&
          ev["event_type"] === "safety_event",
      );
      expect(safetyEvents.length).toBe(4); // 2 kinds x 2 replays
      const uniqueSafetyIds = new Set(
        safetyEvents.map((ev) => String(ev["event_id"])),
      );
      expect(uniqueSafetyIds.size).toBe(2); // distinct per kind, identical on replay!

      const mixLlmCalls = canonical.filter(
        (ev) =>
          ev["session_id"] === "trace-mix-1" && ev["event_type"] === "llm_call",
      );
      expect(mixLlmCalls.length).toBe(1);
      expect(mixLlmCalls[0]!["input_tokens"]).toBe(100);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("preserves full-command gate_bypass beyond 512 chars, verifies doctor auth, and supports IPv6 loopback", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "[::1]:0",
      signozCollectorUrl: signoz.url,
      authTokens: ["secret-ingest-tok"],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const prevTok = process.env["TEST_DOC_TOK"];
    try {
      // 1. Doctor fails against auth-protected IPv6 ingest when token is missing
      const unauthCfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
      const badReport = await runDoctor(unauthCfg, { checkNetwork: true });
      expect(badReport.passed).toBe(false);
      expect(
        badReport.checks.find((c) => c.name === "upstream")?.detail,
      ).toContain("401");

      // 2. Doctor passes with valid token AND IPv6 proxy health check works
      process.env["TEST_DOC_TOK"] = "secret-ingest-tok";
      const authedCfg = makeRelayConfig(dir, ingest.url, {
        mode: "gateway",
        authTokenEnv: "TEST_DOC_TOK",
        otlpProxy: {
          enabled: true,
          listen: "[::1]:0",
          upstream: ingest.url,
          producers: ["codex"],
          promptExport: false,
          failClosed: true,
          socketPath: `${dir}/relay.sock`,
        },
      });
      const v6Proxy = await startRelayProxy(authedCfg);
      try {
        const v6Addr = v6Proxy.url.replace(/^http:\/\//, "");
        const docCfg = {
          ...authedCfg,
          otlpProxy: { ...authedCfg.otlpProxy, listen: v6Addr },
        };
        const goodReport = await runDoctor(docCfg, { checkNetwork: true });
        expect(goodReport.passed).toBe(true);
        expect(
          goodReport.checks.find((c) => c.name === "otlp_proxy")?.status,
        ).toBe("pass");

        // 3. Long >1000-char command with trailing --no-verify retains gate_bypass=true and command_sub="commit"
        const manyFiles = Array.from(
          { length: 45 },
          (_, i) => `src/module_${i}/long_filename_${i}.ts`,
        ).join(" ");
        const longCmd = `git add ${manyFiles} && git commit --no-verify -m "skip hook"`;
        expect(longCmd.length).toBeGreaterThan(1000);
        const ccRecs = normalizeClaudeHook(
          "PreToolUse",
          {
            session_id: "long-cmd-sess",
            tool_use_id: "tu-long-1",
            tool_name: "Bash",
            tool_input: { command: longCmd },
          },
          docCfg,
        );
        for (const r of ccRecs) writeSpoolItem(docCfg, "hook_event", r);
        await flushSpool(docCfg);

        const canonical = extractCanonicalRecords(signoz.captured);
        const toolCall = canonical.find(
          (ev) =>
            ev["session_id"] === "long-cmd-sess" &&
            ev["event_type"] === "tool_call",
        );
        expect(toolCall?.["command_head"]).toBe("git");
        expect(toolCall?.["command_sub"]).toBe("commit");
        expect(toolCall?.["gate_bypass"]).toBe(true);
      } finally {
        await v6Proxy.close();
      }
    } finally {
      if (prevTok === undefined) delete process.env["TEST_DOC_TOK"];
      else process.env["TEST_DOC_TOK"] = prevTok;
      await ingest.close();
      await signoz.close();
    }
  });

  test("preserves full-command metadata for >1000-char commands in direct_otlp Codex proxy and AGY spool", async () => {
    const signoz = await startMockSigNoz();
    const directDir = makeTempDir();
    const directCfg = makeRelayConfig(directDir, signoz.url, {
      mode: "direct_otlp",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: signoz.url,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${directDir}/edge.sock`,
      },
    });
    const directProxy = await startRelayProxy(directCfg);
    const manyFiles = Array.from(
      { length: 45 },
      (_, i) => `src/module_${i}/long_filename_${i}.ts`,
    ).join(" ");
    const longCmd = `git add ${manyFiles} && git commit --no-verify -m "skip hook"`;
    try {
      const codexResp = await httpPost({
        url: `${directProxy.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "direct-long-codex" },
                          },
                          {
                            key: "tool_name",
                            value: { stringValue: "exec_command" },
                          },
                          {
                            key: "arguments",
                            value: {
                              stringValue: JSON.stringify({ cmd: longCmd }),
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(codexResp.status).toBe(200);
      const rawCodex = signoz.captured.at(-1)!.body;
      const codexCaptured = (
        rawCodex[0] === 0x1f && rawCodex[1] === 0x8b
          ? gunzipSync(rawCodex)
          : rawCodex
      ).toString("utf8");
      expect(codexCaptured).toContain('"x.command_sub"');
      expect(codexCaptured).toContain('"commit"');
      expect(codexCaptured).toContain('"x.gate_bypass"');
      expect(codexCaptured).toContain('"1"');
      expect(codexCaptured).not.toContain("x.command_preview");

      processAgyHookEvent(
        {
          conversationId: "direct-long-agy",
          cwd: "/Users/dev/Projects/app",
          toolCall: {
            id: "agy-long-1",
            name: "run_command",
            args: { CommandLine: longCmd },
          },
        },
        directCfg,
        { eventOverride: "PostToolUse", serviceVersion: "2.0.0" },
      );
      await flushSpool(directCfg);
      const agyTraces = signoz.captured
        .filter((r) => r.path === "/v1/traces")
        .map((r) => {
          const raw = r.body;
          return (
            raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw
          ).toString("utf8");
        })
        .join("\n");
      expect(agyTraces).toContain('"agy.command.sub"');
      expect(agyTraces).toContain('"commit"');
      expect(agyTraces).toContain('"agy.command.gate_bypass"');
      expect(agyTraces).toContain('"boolValue":true');
      expect(agyTraces).not.toContain("agy.command.preview");
    } finally {
      await directProxy.close();
      await signoz.close();
    }
  });

  test("sanitizes hook_event bodies posted via /v1/logs and resolves Codex Desktop alias to codex-app-server", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const hookEnvelope = JSON.stringify({
        schema: "agent-introspection.hook-event/1",
        event_id: "ev-otlp-hook-1",
        producer: "claude-code",
        session_id: "otlp-hook-sess",
        event_type: "tool_call",
        occurred_at: "2026-12-11T12:00:00.000Z",
        attrs: {
          tool_name: "Bash",
          tool_use_id: "tu-1",
          command_preview: `echo ${"sk-"}o1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
          prompt: "RAW_OTLP_HOOK_PROMPT_MUST_STRIP",
          tool_input: { content: "RAW_TOOL_INPUT_CONTENT_MUST_STRIP" },
          api_key: `${"sk-"}o2Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
        },
      });
      const jsonHookResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "agent-introspection" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        body: { stringValue: hookEnvelope },
                        attributes: [
                          {
                            key: "event.name",
                            value: {
                              stringValue: "agent_introspection.hook_event",
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(jsonHookResp.status).toBe(200);

      const protoHookResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: encodeExportLogsRequest({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: { stringValue: hookEnvelope },
                      attributes: [
                        {
                          key: "event.name",
                          value: {
                            stringValue: "agent_introspection.hook_event",
                          },
                        },
                      ],
                      unknown: [],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(protoHookResp.status).toBe(200);

      // Malformed hook_event body rejected fail-closed (400)
      const badHookResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        body: { stringValue: "{not-valid-json" },
                        attributes: [
                          {
                            key: "event.name",
                            value: {
                              stringValue: "agent_introspection.hook_event",
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(badHookResp.status).toBe(400);

      const wire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(wire).not.toContain("o1Mp2qR7vN4bL8zW1cFh");
      expect(wire).not.toContain("RAW_OTLP_HOOK_PROMPT_MUST_STRIP");
      expect(wire).not.toContain("RAW_TOOL_INPUT_CONTENT_MUST_STRIP");
      expect(wire).not.toContain("o2Mp2qR7vN4bL8zW1cFh");
      expect(wire).not.toContain("command_preview");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("resolves Codex Desktop service alias to codex-app-server in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const desktopJsonResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "Codex Desktop" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "desktop-json-1" },
                          },
                          { key: "tool_name", value: { stringValue: "shell" } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(desktopJsonResp.status).toBe(200);

      const desktopProtoResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: encodeExportLogsRequest({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "Codex Desktop" },
                  },
                ],
                unknown: [],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      eventName: "codex.tool_result",
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.tool_result" },
                        },
                        {
                          key: "conversation.id",
                          value: { stringValue: "desktop-proto-1" },
                        },
                        { key: "tool_name", value: { stringValue: "shell" } },
                      ],
                      unknown: [],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(desktopProtoResp.status).toBe(200);

      const canonical = extractCanonicalRecords(signoz.captured);
      const desktopJsonEvs = canonical.filter(
        (ev) => ev["session_id"] === "desktop-json-1",
      );
      const desktopProtoEvs = canonical.filter(
        (ev) => ev["session_id"] === "desktop-proto-1",
      );
      expect(desktopJsonEvs.length).toBe(2);
      expect(desktopProtoEvs.length).toBe(2);
      expect(desktopJsonEvs[0]!["harness"]).toBe("codex-app-server");
      expect(desktopProtoEvs[0]!["harness"]).toBe("codex-app-server");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("normalizes codex.user_prompt to canonical turn start and scrubs secrets when promptExport is enabled", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: true,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const pastedSecret = `${"sk-"}p1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
      const resp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        timeUnixNano: "1735689600000000000",
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.user_prompt" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "codex-prompt-sess-1" },
                          },
                          {
                            key: "prompt",
                            value: {
                              stringValue: `Fix auth using ${pastedSecret}`,
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(200);
      const wire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(wire).not.toContain(pastedSecret);
      expect(wire).toContain("Fix auth using");
      const canonical = extractCanonicalRecords(signoz.captured);
      const turn = canonical.find(
        (ev) =>
          ev["session_id"] === "codex-prompt-sess-1" &&
          ev["event_type"] === "turn",
      );
      expect(turn?.["phase"]).toBe("start");
      expect(String(turn?.["prompt_text"] ?? "")).toContain("Fix auth using");
      expect(String(turn?.["prompt_text"] ?? "")).not.toContain(pastedSecret);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("enforces --auth-token-file, strips native /v1/traces command previews, and parses stringValue Codex SSE counters", async () => {
    const dir = makeTempDir();
    const tokenFile = `${dir}/ingest-auth-tokens`;
    writeFileSync(tokenFile, "# comment\nfile-token-alpha\n", { mode: 0o600 });
    const signoz = await startMockSigNoz();
    const cliCfg = parseServerCli(
      [
        "--listen",
        "127.0.0.1:0",
        "--upstream",
        signoz.url,
        "--auth-token-file",
        tokenFile,
      ],
      {},
    );
    const ingest = await startGatewayServer(cliCfg);
    try {
      const unauth = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from('{"resourceSpans":[]}', "utf8"),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(unauth.status).toBe(401);

      const authHeader = { Authorization: "Bearer file-token-alpha" };
      // Native JSON & Protobuf traces carrying agy.command.preview must strip it before forwarding
      const traceJsonResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "antigravity-cli" },
                    },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        name: "execute_tool run_command",
                        attributes: [
                          {
                            key: "agy.command.preview",
                            value: {
                              stringValue: "uv run pytest -q && echo PRIVATE",
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        headers: authHeader,
        timeoutMs: 3000,
      });
      expect(traceJsonResp.status).toBe(200);

      const traceProtoResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: encodeExportTracesRequest({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    {
                      name: "execute_tool run_command",
                      attributes: [
                        {
                          key: "agy.command.preview",
                          value: { stringValue: "git commit --no-verify" },
                        },
                      ],
                      unknown: [],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        headers: authHeader,
        timeoutMs: 3000,
      });
      expect(traceProtoResp.status).toBe(200);

      const allWire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(allWire).not.toContain("agy.command.preview");
      expect(allWire).not.toContain("echo PRIVATE");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("parses stringValue Codex SSE token counters in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const sseJsonResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.sse_event" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "sse-str-json" },
                          },
                          {
                            key: "input_token_count",
                            value: { stringValue: "1200" },
                          },
                          {
                            key: "cached_token_count",
                            value: { stringValue: "900" },
                          },
                          {
                            key: "output_token_count",
                            value: { stringValue: "340" },
                          },
                          {
                            key: "reasoning_token_count",
                            value: { stringValue: "75" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(sseJsonResp.status).toBe(200);

      const sseProtoResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: encodeExportLogsRequest({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "codex_cli_rs" },
                  },
                ],
                unknown: [],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      eventName: "codex.sse_event",
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.sse_event" },
                        },
                        {
                          key: "conversation.id",
                          value: { stringValue: "sse-str-proto" },
                        },
                        {
                          key: "input_token_count",
                          value: { stringValue: "1200" },
                        },
                        {
                          key: "cached_token_count",
                          value: { stringValue: "900" },
                        },
                        {
                          key: "output_token_count",
                          value: { stringValue: "340" },
                        },
                        {
                          key: "reasoning_token_count",
                          value: { stringValue: "75" },
                        },
                      ],
                      unknown: [],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(sseProtoResp.status).toBe(200);

      const canonical = extractCanonicalRecords(signoz.captured);
      for (const sid of ["sse-str-json", "sse-str-proto"]) {
        const llm = canonical.find(
          (ev) => ev["session_id"] === sid && ev["event_type"] === "llm_call",
        );
        expect(llm?.["input_tokens"]).toBe(1200);
        expect(llm?.["cached_input_tokens"]).toBe(900);
        expect(llm?.["output_tokens"]).toBe(340);
        expect(llm?.["reasoning_tokens"]).toBe(75);
      }
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("normalizes Claude api_error and api_retries_exhausted to failed canonical llm_call in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const errJsonResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "claude-code" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "api_error" },
                          },
                          {
                            key: "session.id",
                            value: { stringValue: "cc-err-json" },
                          },
                          {
                            key: "model",
                            value: { stringValue: "claude-opus-4-6" },
                          },
                          { key: "status_code", value: { stringValue: "429" } },
                          { key: "attempt", value: { intValue: "2" } },
                          {
                            key: "error",
                            value: {
                              stringValue: "Raw secret rate limit detail",
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(errJsonResp.status).toBe(200);

      const errProtoResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: encodeExportLogsRequest({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "claude-code" },
                  },
                ],
                unknown: [],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      eventName: "api_retries_exhausted",
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "api_retries_exhausted" },
                        },
                        {
                          key: "session.id",
                          value: { stringValue: "cc-err-proto" },
                        },
                        {
                          key: "model",
                          value: { stringValue: "claude-opus-4-6" },
                        },
                        { key: "attempt", value: { intValue: "4" } },
                        {
                          key: "error",
                          value: { stringValue: "Overloaded 529 raw detail" },
                        },
                      ],
                      unknown: [],
                    },
                  ],
                  unknown: [],
                },
              ],
              unknown: [],
            },
          ],
          unknown: [],
        }),
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(errProtoResp.status).toBe(200);

      const wire = signoz.captured
        .map((r) => r.body.toString("utf8"))
        .join("\n");
      expect(wire).not.toContain("Raw secret rate limit detail");
      expect(wire).not.toContain("Overloaded 529 raw detail");

      const canonical = extractCanonicalRecords(signoz.captured);
      const errJson = canonical.find(
        (ev) =>
          ev["session_id"] === "cc-err-json" && ev["event_type"] === "llm_call",
      );
      const errProto = canonical.find(
        (ev) =>
          ev["session_id"] === "cc-err-proto" &&
          ev["event_type"] === "llm_call",
      );
      expect(errJson?.["outcome"]).toBe("failed");
      expect(errJson?.["error_class"]).toBe("http_429");
      expect(errJson?.["attempt"]).toBe(2);
      expect(errProto?.["outcome"]).toBe("failed");
      expect(errProto?.["error_class"]).toBe("overloaded");
      expect(errProto?.["attempt"]).toBe(4);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("preserves distinct hook and proxy endpoints across mixed direct_otlp spool replay", async () => {
    const dir = makeTempDir();
    const hookCollector = await startMockSigNoz();
    const proxyCollector = await startMockSigNoz();
    const cfg = makeRelayConfig(dir, hookCollector.url, {
      mode: "direct_otlp",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: proxyCollector.url,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const hookRec = normalizeClaudeHook(
      "PreToolUse",
      {
        session_id: "split-hook-sess",
        tool_use_id: "tu-split-1",
        tool_name: "Bash",
        tool_input: { command: "echo ok" },
      },
      cfg,
    )[0]!;
    writeSpoolItem(cfg, "hook_event", hookRec);
    writeSpoolItem(cfg, "otlp_logs", {
      content_type: "application/json",
      target_endpoint: proxyCollector.url,
      body_base64: Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "conversation.id",
                          value: { stringValue: "split-proxy-sess" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      ).toString("base64"),
    });
    try {
      await flushSpool(cfg);
      const hookText = hookCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      const proxyText = proxyCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(hookText).toContain("split-hook-sess");
      expect(hookText).not.toContain("split-proxy-sess");
      expect(proxyText).toContain("split-proxy-sess");
      expect(proxyText).not.toContain("split-hook-sess");
    } finally {
      await hookCollector.close();
      await proxyCollector.close();
    }
  });

  test("rejects empty or comments-only ingest auth token files and blank env token sources", () => {
    const dir = makeTempDir();
    const emptyFile = `${dir}/empty-tokens`;
    const commentsFile = `${dir}/comments-tokens`;
    writeFileSync(emptyFile, "", "utf8");
    writeFileSync(commentsFile, "# comment only\n   \n# another\n", "utf8");

    expect(() => parseServerCli(["--auth-token-file", emptyFile], {})).toThrow(
      "no valid tokens",
    );
    expect(() =>
      parseServerCli(["--auth-token-file", commentsFile], {}),
    ).toThrow("no valid tokens");
    expect(() =>
      parseServerCli([], { INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE: emptyFile }),
    ).toThrow("no valid tokens");
    expect(() =>
      parseServerCli([], { INTROSPECTION_GATEWAY_AUTH_TOKENS: " , #only " }),
    ).toThrow("no valid tokens");
    expect(parseServerCli([], {}).authTokens).toEqual([]);
  });

  test("maps AGY chat step statuses FAILED/ERROR to failed and CANCELED to cancelled", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const statuses = [
      { step: "FAILED", expected: "failed" },
      { step: "CANCELED", expected: "cancelled" },
      { step: "ERROR", expected: "failed" },
      { step: "DONE", expected: "succeeded" },
    ];
    try {
      const resp = await httpPost({
        url: `${ingest.url}/v1/events`,
        body: Buffer.from(
          JSON.stringify({
            schema: "agent-introspection.relay-batch/1",
            host_id: "agy-host",
            relay_version: "0.1.0",
            items: statuses.map((s, idx) => ({
              schema: "agent-introspection.relay-batch/1",
              id: `agy-status-${idx}`,
              ts: "2026-12-11T16:40:00Z",
              host_id: "agy-host",
              kind: "agy_span",
              payload: {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "antigravity-cli" },
                    },
                  ],
                },
                items: [
                  {
                    traceId: `0000000000000000000000000000000${idx + 1}`,
                    spanId: `000000000000000${idx + 1}`,
                    name: "chat",
                    startTimeUnixNano: "1797007200000000000",
                    endTimeUnixNano: "1797007201000000000",
                    attributes: [
                      {
                        key: "gen_ai.conversation.id",
                        value: { stringValue: `agy-sess-${s.step}` },
                      },
                      {
                        key: "gen_ai.request.model",
                        value: { stringValue: "gemini-3-pro" },
                      },
                      {
                        key: "gen_ai.response.model",
                        value: { stringValue: "gemini-3-pro" },
                      },
                      {
                        key: "gen_ai.usage.input_tokens",
                        value: { intValue: "100" },
                      },
                      {
                        key: "gen_ai.usage.output_tokens",
                        value: { intValue: "20" },
                      },
                      {
                        key: "agy.step_status",
                        value: { stringValue: s.step },
                      },
                    ],
                  },
                ],
              },
            })),
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(200);
      const canonical = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "llm_call",
      );
      for (const s of statuses) {
        const rec = canonical.find(
          (c) => c["session_id"] === `agy-sess-${s.step}`,
        );
        expect(rec).toBeDefined();
        expect(rec?.["outcome"]).toBe(s.expected);
        if (s.expected === "succeeded") {
          expect(rec?.["error_class"]).toBe("");
        } else {
          expect(rec?.["error_class"]).toBe(s.step);
        }
      }
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("honors distinct proxy target_endpoint during ingest-mode spool replay", async () => {
    const dir = makeTempDir();
    const ingestCollector = await startMockSigNoz();
    const proxyCollector = await startMockSigNoz();
    const cfg = makeRelayConfig(dir, ingestCollector.url, {
      mode: "gateway",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: proxyCollector.url,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      harness: "claude-code",
      event_name: "PreToolUse",
      session_id: "ingest-split-hook",
      ts: "2026-12-11T16:40:00Z",
    });
    writeSpoolItem(cfg, "otlp_logs", {
      content_type: "application/json",
      target_endpoint: proxyCollector.url,
      body_base64: Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "codex-cli" } },
                ],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "conversation.id",
                          value: { stringValue: "ingest-split-proxy" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      ).toString("base64"),
    });
    try {
      await flushSpool(cfg);
      const ingestText = ingestCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      const proxyText = proxyCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(ingestText).toContain("ingest-split-hook");
      expect(ingestText).not.toContain("ingest-split-proxy");
      expect(proxyText).toContain("ingest-split-proxy");
      expect(proxyText).not.toContain("ingest-split-hook");
    } finally {
      await ingestCollector.close();
      await proxyCollector.close();
    }
  });

  test("scrubs AGY invoke_subagent Role credentials in ingest and direct_otlp modes", async () => {
    const canary = `${"sk-"}r1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    for (const mode of ["gateway", "direct_otlp"] as const) {
      for (const promptExport of [false, true]) {
        const dir = makeTempDir();
        const collector = await startMockSigNoz();
        const cfg = makeRelayConfig(dir, collector.url, { mode, promptExport });
        processAgyHookEvent(
          {
            conversationId: `agy-role-${mode}-${String(promptExport)}`,
            toolCall: {
              id: "tc-sub-1",
              name: "invoke_subagent",
              args: {
                TypeName: "research",
                Role: `Investigate token ${canary} in /Users/alice/repo`,
                Model: "inherit",
              },
            },
          },
          cfg,
          { eventOverride: "PostToolUse" },
        );
        try {
          await flushSpool(cfg);
          const wire = collector.captured
            .map((r) =>
              (r.body[0] === 0x1f && r.body[1] === 0x8b
                ? gunzipSync(r.body)
                : r.body
              ).toString("utf8"),
            )
            .join("\n");
          expect(wire).not.toContain(canary);
          if (!promptExport) {
            expect(wire).not.toContain("agy.subagent.role");
          } else {
            expect(wire).toContain("agy.subagent.role");
            expect(wire).not.toContain("/Users/alice/");
          }
        } finally {
          await collector.close();
        }
      }
    }
  });

  test("strips x.command_preview on live and replayed Codex proxy traffic with mode=ingest and direct proxy upstream", async () => {
    const dir = makeTempDir();
    const hookIngest = await startMockSigNoz();
    const directProxyCollector = await startMockSigNoz();
    const cfg = makeRelayConfig(dir, hookIngest.url, {
      mode: "gateway",
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: directProxyCollector.url,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const codexBody = Buffer.from(
      JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.tool_result" },
                      },
                      {
                        key: "tool_name",
                        value: { stringValue: "shell_command" },
                      },
                      {
                        key: "arguments",
                        value: {
                          stringValue: JSON.stringify({
                            command:
                              "pytest -q && git commit --no-verify -m ok",
                          }),
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const proxy = await startRelayProxy(cfg);
    try {
      const resp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: codexBody,
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(200);
      const liveText = directProxyCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(liveText).not.toContain("x.command_preview");
      expect(liveText).toContain("x.command_head");
      expect(liveText).toContain("pytest");

      // Also verify offline replay of a pre-spooled item with x.command_preview strips it before direct collector delivery
      writeSpoolItem(cfg, "otlp_logs", {
        content_type: "application/json",
        target_endpoint: directProxyCollector.url,
        body_base64: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_cli_rs" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.tool_result" },
                          },
                          {
                            key: "x.command_preview",
                            value: { stringValue: "echo secret-preview" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ).toString("base64"),
      });
      await flushSpool(cfg);
      const allProxyText = directProxyCollector.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(allProxyText).not.toContain("x.command_preview");
      expect(allProxyText).not.toContain("secret-preview");
    } finally {
      await proxy.close();
      await hookIngest.close();
      await directProxyCollector.close();
    }
  });

  test("normalizes native OMP root invoke_agent spans to canonical turn events in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const jsonResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    { key: "service.name", value: { stringValue: "oh-my-pi" } },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId: "11111111111111111111111111111111",
                        spanId: "1111111111111111",
                        name: "invoke_agent",
                        startTimeUnixNano: "1797007200000000000",
                        endTimeUnixNano: "1797007202500000000",
                        status: { code: 2, message: "rate_limited" },
                        attributes: [
                          {
                            key: "gen_ai.operation.name",
                            value: { stringValue: "invoke_agent" },
                          },
                          {
                            key: "omp.session.id",
                            value: { stringValue: "omp-turn-json" },
                          },
                          {
                            key: "omp.interrupted",
                            value: { boolValue: true },
                          },
                        ],
                      },
                      {
                        traceId: "11111111111111111111111111111111",
                        spanId: "2222222222222222",
                        parentSpanId: "1111111111111111",
                        name: "invoke_agent",
                        startTimeUnixNano: "1797007200100000000",
                        endTimeUnixNano: "1797007200500000000",
                        attributes: [
                          {
                            key: "omp.session.id",
                            value: { stringValue: "omp-turn-nested" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(jsonResp.status).toBe(200);

      const startBuf = Buffer.alloc(8);
      startBuf.writeBigUInt64LE(1797007210000000000n, 0);
      const endBuf = Buffer.alloc(8);
      endBuf.writeBigUInt64LE(1797007211250000000n, 0);
      const protoBody = encodeExportTracesRequest({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "oh-my-pi" } },
              ],
              unknown: [],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    name: "invoke_agent",
                    attributes: [
                      {
                        key: "omp.session.id",
                        value: { stringValue: "omp-turn-proto" },
                      },
                    ],
                    unknown: [
                      { fieldNumber: 7, wireType: 1, raw: startBuf },
                      { fieldNumber: 8, wireType: 1, raw: endBuf },
                    ],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      const protoResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: protoBody,
        contentType: "application/x-protobuf",
        timeoutMs: 3000,
      });
      expect(protoResp.status).toBe(200);

      const turns = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "turn",
      );
      const jsonTurn = turns.find((t) => t["session_id"] === "omp-turn-json");
      expect(jsonTurn).toBeDefined();
      expect(jsonTurn?.["harness"]).toBe("oh-my-pi");
      expect(jsonTurn?.["phase"]).toBe("end");
      expect(jsonTurn?.["duration_ms"]).toBe(2500);
      expect(jsonTurn?.["errored"]).toBe(true);
      expect(jsonTurn?.["interrupted"]).toBe(true);
      expect(
        turns.find((t) => t["session_id"] === "omp-turn-nested"),
      ).toBeUndefined();

      const protoTurn = turns.find((t) => t["session_id"] === "omp-turn-proto");
      expect(protoTurn).toBeDefined();
      expect(protoTurn?.["duration_ms"]).toBe(1250);
      expect(protoTurn?.["errored"]).toBe(false);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("enforces central promptExport=false on opted-in AGY agy.subagent.role in spans and logs", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, {
      mode: "gateway",
      promptExport: true,
    });
    processAgyHookEvent(
      {
        conversationId: "agy-central-role-strip",
        toolCall: {
          id: "tc-sub-central",
          name: "invoke_subagent",
          args: {
            TypeName: "research",
            Role: "ConfidentialProjectCodenameZeta",
            Model: "inherit",
          },
        },
      },
      cfg,
      { eventOverride: "PostToolUse" },
    );
    try {
      await flushSpool(cfg);
      const wire = signoz.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(wire).not.toContain("ConfidentialProjectCodenameZeta");
      expect(wire).not.toContain("agy.subagent.role");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("deduplicates Codex handle_responses span + response.completed log into one canonical llm_call and normalizes session_task.turn in JSON", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const traceResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex-app-server" },
                    },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                        spanId: "aaaaaaaaaaaaaaaa",
                        name: "handle_responses",
                        startTimeUnixNano: "1797007200000000000",
                        endTimeUnixNano: "1797007201500000000",
                        attributes: [
                          {
                            key: "conversation.id",
                            value: { stringValue: "codex-conv-json" },
                          },
                          {
                            key: "gen_ai.request.model",
                            value: { stringValue: "gpt-5.4" },
                          },
                          {
                            key: "gen_ai.usage.input_tokens",
                            value: { intValue: "400" },
                          },
                          {
                            key: "gen_ai.usage.output_tokens",
                            value: { intValue: "80" },
                          },
                        ],
                      },
                      {
                        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                        spanId: "bbbbbbbbbbbbbbbb",
                        parentSpanId: "cccccccccccccccc",
                        name: "session_task.turn",
                        startTimeUnixNano: "1797007200000000000",
                        endTimeUnixNano: "1797007204200000000",
                        attributes: [
                          {
                            key: "thread.id",
                            value: { stringValue: "codex-thread-json" },
                          },
                          {
                            key: "turn.id",
                            value: { stringValue: "turn-json-1" },
                          },
                          {
                            key: "codex.turn.token_usage.reasoning_output_tokens",
                            value: { intValue: "45" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(traceResp.status).toBe(200);

      const logResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex-app-server" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.sse_event" },
                          },
                          {
                            key: "event.kind",
                            value: { stringValue: "response.completed" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "codex-conv-json" },
                          },
                          {
                            key: "model",
                            value: { stringValue: "gpt-5.4" },
                          },
                          {
                            key: "input_token_count",
                            value: { intValue: "400" },
                          },
                          {
                            key: "output_token_count",
                            value: { intValue: "80" },
                          },
                        ],
                      },
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "codex.sse_event" },
                          },
                          {
                            key: "event.kind",
                            value: { stringValue: "response.failed" },
                          },
                          {
                            key: "conversation.id",
                            value: { stringValue: "codex-disc-json" },
                          },
                          { key: "model", value: { stringValue: "gpt-5.4" } },
                          {
                            key: "error.message",
                            value: {
                              stringValue:
                                "stream disconnected before completion: reset",
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(logResp.status).toBe(200);

      const canonical = extractCanonicalRecords(signoz.captured);
      const jsonCalls = canonical.filter(
        (c) =>
          c["event_type"] === "llm_call" &&
          c["session_id"] === "codex-conv-json",
      );
      expect(jsonCalls).toHaveLength(1);
      expect(jsonCalls[0]).toMatchObject({
        input_tokens: 400,
        output_tokens: 80,
        duration_ms: 1500,
        stream_disconnected: false,
        outcome: "succeeded",
      });
      const jsonDisc = canonical.find(
        (c) => c["session_id"] === "codex-disc-json",
      );
      expect(jsonDisc).toMatchObject({
        outcome: "failed",
        stream_disconnected: true,
        error_class: "stream_disconnected",
      });
      const jsonTurn = canonical.find(
        (c) => c["session_id"] === "codex-thread-json",
      );
      expect(jsonTurn).toMatchObject({
        event_type: "turn",
        turn_id: "turn-json-1",
        duration_ms: 4200,
        thinking_tokens: 45,
        errored: false,
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("deduplicates Codex handle_responses + response.completed and normalizes stream_disconnected in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      const startBuf = Buffer.alloc(8);
      startBuf.writeBigUInt64LE(1797007210000000000n, 0);
      const endBuf = Buffer.alloc(8);
      endBuf.writeBigUInt64LE(1797007213000000000n, 0);
      const protoTrace = encodeExportTracesRequest({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
              unknown: [],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    name: "handle_responses",
                    attributes: [
                      {
                        key: "thread.id",
                        value: { stringValue: "codex-thread-proto" },
                      },
                      { key: "model", value: { stringValue: "gpt-5.4" } },
                      {
                        key: "gen_ai.usage.input_tokens",
                        value: { intValue: "250" },
                      },
                      {
                        key: "gen_ai.usage.output_tokens",
                        value: { intValue: "60" },
                      },
                    ],
                    unknown: [
                      { fieldNumber: 7, wireType: 1, raw: startBuf },
                      { fieldNumber: 8, wireType: 1, raw: endBuf },
                    ],
                  },
                  {
                    name: "session_task.turn",
                    attributes: [
                      {
                        key: "thread.id",
                        value: { stringValue: "codex-thread-proto" },
                      },
                      {
                        key: "turn.id",
                        value: { stringValue: "turn-proto-1" },
                      },
                    ],
                    status: { message: "stream_error", unknown: [] },
                    unknown: [
                      { fieldNumber: 7, wireType: 1, raw: startBuf },
                      { fieldNumber: 8, wireType: 1, raw: endBuf },
                    ],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/traces`,
            body: protoTrace,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const protoLogs = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.sse_event" },
                      },
                      {
                        key: "event.kind",
                        value: { stringValue: "response.completed" },
                      },
                      {
                        key: "conversation.id",
                        value: { stringValue: "codex-thread-proto" },
                      },
                      { key: "model", value: { stringValue: "gpt-5.4" } },
                      {
                        key: "input_token_count",
                        value: { intValue: "250" },
                      },
                      {
                        key: "output_token_count",
                        value: { intValue: "60" },
                      },
                    ],
                    unknown: [],
                  },
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.sse_event" },
                      },
                      {
                        key: "event.kind",
                        value: { stringValue: "response.failed" },
                      },
                      {
                        key: "conversation.id",
                        value: { stringValue: "codex-disc-proto" },
                      },
                      { key: "model", value: { stringValue: "gpt-5.4" } },
                      {
                        key: "error.message",
                        value: {
                          stringValue:
                            "stream disconnected before completion: unexpected EOF",
                        },
                      },
                    ],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: protoLogs,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const canonical = extractCanonicalRecords(signoz.captured);
      const protoCalls = canonical.filter(
        (c) =>
          c["event_type"] === "llm_call" &&
          c["session_id"] === "codex-thread-proto",
      );
      expect(protoCalls.length).toBe(1);
      expect(protoCalls[0]?.["input_tokens"]).toBe(250);
      expect(protoCalls[0]?.["duration_ms"]).toBe(3000);
      expect(protoCalls[0]?.["stream_disconnected"]).toBe(false);

      const discCall = canonical.find(
        (c) =>
          c["event_type"] === "llm_call" &&
          c["session_id"] === "codex-disc-proto",
      );
      expect(discCall?.["outcome"]).toBe("failed");
      expect(discCall?.["stream_disconnected"]).toBe(true);
      expect(discCall?.["error_class"]).toBe("stream_disconnected");

      const protoTurn = canonical.find(
        (c) =>
          c["event_type"] === "turn" &&
          c["session_id"] === "codex-thread-proto",
      );
      expect(protoTurn?.["turn_id"]).toBe("turn-proto-1");
      expect(protoTurn?.["duration_ms"]).toBe(3000);
      expect(protoTurn?.["errored"]).toBe(true);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("strips opaque credential keys from hook envelopes and normalizes Claude tool_result without duplicate failures", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
    const opaqueHookCred = "opaque-hook-secret-value-445566";
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      event_id: "claude-call-ok",
      producer: "claude-code",
      session_id: "cl-tool-sess",
      event_type: "tool_call",
      occurred_at: "2026-12-11T17:30:00Z",
      attrs: {
        tool_use_id: "cl-tu-ok",
        tool_name: "Bash",
        workdir: "/repo/claude",
        apiKey: opaqueHookCred,
        nested: { client_secret: opaqueHookCred, token: opaqueHookCred },
      },
    });
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      event_id: "claude-fail-hook",
      producer: "claude-code",
      session_id: "cl-tool-sess",
      event_type: "tool_failure",
      occurred_at: "2026-12-11T17:30:01Z",
      attrs: {
        tool_use_id: "cl-tu-fail",
        tool_name: "Bash",
        failure_signature: "exit status 2",
        exit_code: 2,
      },
    });
    try {
      await flushSpool(cfg);
      const claudeResp = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "claude-code" },
                    },
                  ],
                },
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "claude_code.tool_result" },
                          },
                          {
                            key: "session.id",
                            value: { stringValue: "cl-tool-sess" },
                          },
                          {
                            key: "tool_use_id",
                            value: { stringValue: "cl-tu-ok" },
                          },
                          { key: "tool_name", value: { stringValue: "Bash" } },
                          { key: "success", value: { stringValue: "true" } },
                          { key: "duration_ms", value: { intValue: "85" } },
                        ],
                      },
                      {
                        attributes: [
                          {
                            key: "event.name",
                            value: { stringValue: "claude_code.tool_result" },
                          },
                          {
                            key: "session.id",
                            value: { stringValue: "cl-tool-sess" },
                          },
                          {
                            key: "tool_use_id",
                            value: { stringValue: "cl-tu-fail" },
                          },
                          { key: "tool_name", value: { stringValue: "Bash" } },
                          { key: "success", value: { stringValue: "false" } },
                          { key: "duration_ms", value: { intValue: "20" } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(claudeResp.status).toBe(200);
      const wire = signoz.captured
        .map((r) =>
          (r.body[0] === 0x1f && r.body[1] === 0x8b
            ? gunzipSync(r.body)
            : r.body
          ).toString("utf8"),
        )
        .join("\n");
      expect(wire).not.toContain(opaqueHookCred);

      const toolResults = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "tool_result",
      );
      const claudeOk = toolResults.filter((r) => r["call_id"] === "cl-tu-ok");
      const claudeFail = toolResults.filter(
        (r) => r["call_id"] === "cl-tu-fail",
      );
      expect(claudeOk.length).toBe(1);
      expect(claudeOk[0]?.["outcome"]).toBe("succeeded");
      expect(claudeOk[0]?.["duration_ms"]).toBe(85);
      expect(claudeOk[0]?.["workdir"]).toBe("/repo/claude");
      expect(new Set(claudeFail.map((r) => r["event_id"])).size).toBe(1);
      expect(claudeFail.at(-1)?.["outcome"]).toBe("failed");
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("normalizes successful OMP execute_tool spans with hook correlation without duplicate failures", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      event_id: "omp-call-ok",
      producer: "omp",
      session_id: "omp-tool-sess",
      event_type: "tool_call",
      occurred_at: "2026-12-11T17:30:02Z",
      attrs: {
        tool_use_id: "omp-tu-ok",
        tool_name: "bash",
        workdir: "/repo/omp",
      },
    });
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      event_id: "omp-fail-hook",
      producer: "omp",
      session_id: "omp-tool-sess",
      event_type: "tool_failure",
      occurred_at: "2026-12-11T17:30:03Z",
      attrs: {
        tool_use_id: "omp-tu-fail",
        tool_name: "bash",
        failure_signature: "command failed",
        exit_code: 1,
      },
    });
    try {
      await flushSpool(cfg);
      const ompResp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    { key: "service.name", value: { stringValue: "oh-my-pi" } },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId: "12345678123456781234567812345678",
                        spanId: "1234567812345678",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007200000000000",
                        endTimeUnixNano: "1797007200350000000",
                        attributes: [
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "omp-tu-ok" },
                          },
                          {
                            key: "gen_ai.tool.name",
                            value: { stringValue: "bash" },
                          },
                        ],
                      },
                      {
                        traceId: "12345678123456781234567812345678",
                        spanId: "8765432187654321",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007201000000000",
                        endTimeUnixNano: "1797007201100000000",
                        status: { code: 2, message: "failed" },
                        attributes: [
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "omp-tu-fail" },
                          },
                          {
                            key: "gen_ai.tool.name",
                            value: { stringValue: "bash" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(ompResp.status).toBe(200);
      const toolResults = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "tool_result",
      );
      const ompOk = toolResults.filter((r) => r["call_id"] === "omp-tu-ok");
      const ompFail = toolResults.filter((r) => r["call_id"] === "omp-tu-fail");
      expect(ompOk.length).toBe(1);
      expect(ompOk[0]?.["outcome"]).toBe("succeeded");
      expect(ompOk[0]?.["duration_ms"]).toBe(350);
      expect(ompOk[0]?.["session_id"]).toBe("omp-tool-sess");
      expect(ompOk[0]?.["workdir"]).toBe("/repo/omp");
      expect(new Set(ompFail.map((r) => r["event_id"])).size).toBe(1);
      expect(ompFail.at(-1)?.["outcome"]).toBe("failed");
      expect(ompFail.at(-1)?.["duration_ms"]).toBe(100);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("preserves native-only failed Claude tool_result and OMP execute_tool when no hook failure exists", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: Buffer.from(
              JSON.stringify({
                resourceLogs: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "claude-code" },
                        },
                      ],
                    },
                    scopeLogs: [
                      {
                        logRecords: [
                          {
                            attributes: [
                              {
                                key: "event.name",
                                value: {
                                  stringValue: "claude_code.tool_result",
                                },
                              },
                              {
                                key: "session.id",
                                value: { stringValue: "cl-native-only" },
                              },
                              {
                                key: "tool_use_id",
                                value: { stringValue: "cl-native-fail-1" },
                              },
                              {
                                key: "tool_name",
                                value: { stringValue: "Bash" },
                              },
                              {
                                key: "success",
                                value: { stringValue: "false" },
                              },
                              {
                                key: "error_type",
                                value: { stringValue: "command_failed" },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/traces`,
            body: Buffer.from(
              JSON.stringify({
                resourceSpans: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "oh-my-pi" },
                        },
                      ],
                    },
                    scopeSpans: [
                      {
                        spans: [
                          {
                            traceId: "99999999999999999999999999999999",
                            spanId: "9999999999999999",
                            name: "execute_tool bash",
                            startTimeUnixNano: "1797007200000000000",
                            endTimeUnixNano: "1797007200120000000",
                            status: { code: 2, message: "exit_1" },
                            attributes: [
                              {
                                key: "omp.session.id",
                                value: { stringValue: "omp-native-only" },
                              },
                              {
                                key: "gen_ai.tool.call.id",
                                value: { stringValue: "omp-native-fail-1" },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const toolResults = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "tool_result",
      );
      expect(
        toolResults.find((r) => r["call_id"] === "cl-native-fail-1"),
      ).toMatchObject({
        harness: "claude-code",
        outcome: "failed",
        error_class: "command_failed",
      });
      expect(
        toolResults.find((r) => r["call_id"] === "omp-native-fail-1"),
      ).toMatchObject({
        harness: "oh-my-pi",
        outcome: "failed",
        error_class: "exit_1",
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("normalizes omp.user_prompt and agy.user_prompt (including agy_log batch) into canonical turn start and safety events", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, {
      mode: "gateway",
      promptExport: true,
    });
    processAgyHookEvent(
      {
        conversationId: "agy-prompt-canon-1",
        modelName: "gemini-3-pro",
        cwd: "/repo/agy",
        lastUserInput: `Use token ${"sk-"}u1Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
      },
      cfg,
      { eventOverride: "PreInvocation" },
    );
    try {
      await flushSpool(cfg);
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: Buffer.from(
              JSON.stringify({
                resourceLogs: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "oh-my-pi" },
                        },
                      ],
                    },
                    scopeLogs: [
                      {
                        logRecords: [
                          {
                            attributes: [
                              {
                                key: "event.name",
                                value: { stringValue: "omp.user_prompt" },
                              },
                              {
                                key: "session.id",
                                value: { stringValue: "omp-prompt-canon-1" },
                              },
                              {
                                key: "prompt",
                                value: {
                                  stringValue: `Deploy with ${"ghp_"}v1Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`,
                                },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const canonical = extractCanonicalRecords(signoz.captured);
      const agyTurn = canonical.find(
        (c) =>
          c["event_type"] === "turn" &&
          c["session_id"] === "agy-prompt-canon-1",
      );
      expect(agyTurn).toMatchObject({
        harness: "antigravity-cli",
        phase: "start",
      });
      expect(agyTurn?.["prompt_text"]).toBeUndefined();
      expect(
        canonical.some(
          (c) =>
            c["event_type"] === "safety_event" &&
            c["session_id"] === "agy-prompt-canon-1" &&
            c["kind"] === "prefixed_key",
        ),
      ).toBe(true);

      const ompTurn = canonical.find(
        (c) =>
          c["event_type"] === "turn" &&
          c["session_id"] === "omp-prompt-canon-1",
      );
      expect(ompTurn).toMatchObject({
        harness: "oh-my-pi",
        phase: "start",
      });
      expect(ompTurn?.["prompt_text"]).toBeUndefined();
      expect(
        canonical.some(
          (c) =>
            c["event_type"] === "safety_event" &&
            c["session_id"] === "omp-prompt-canon-1" &&
            c["kind"] === "prefixed_key",
        ),
      ).toBe(true);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("maps OMP pi.gen_ai.tool.status error/aborted/blocked and deduplicates error against hook failure", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
    writeSpoolItem(cfg, "hook_event", {
      schema: "agent-introspection.hook-event/1",
      event_id: "omp-pi-fail-hook",
      producer: "omp",
      session_id: "omp-pi-sess",
      event_type: "tool_failure",
      occurred_at: "2026-12-12T10:30:00Z",
      attrs: {
        tool_use_id: "pi-call-dedup",
        tool_name: "bash",
        failure_signature: "hook exit 2",
        exit_code: 2,
      },
    });
    try {
      await flushSpool(cfg);
      const resp = await httpPost({
        url: `${ingest.url}/v1/traces`,
        body: Buffer.from(
          JSON.stringify({
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    { key: "service.name", value: { stringValue: "oh-my-pi" } },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId: "33333333333333333333333333333333",
                        spanId: "3333333333333331",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007200000000000",
                        endTimeUnixNano: "1797007200100000000",
                        attributes: [
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "omp-pi-sess" },
                          },
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "pi-call-dedup" },
                          },
                          {
                            key: "pi.gen_ai.tool.status",
                            value: { stringValue: "error" },
                          },
                        ],
                      },
                      {
                        traceId: "33333333333333333333333333333333",
                        spanId: "3333333333333332",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007200200000000",
                        endTimeUnixNano: "1797007200300000000",
                        attributes: [
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "omp-pi-sess" },
                          },
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "pi-call-err-only" },
                          },
                          {
                            key: "pi.gen_ai.tool.status",
                            value: { stringValue: "error" },
                          },
                        ],
                      },
                      {
                        traceId: "33333333333333333333333333333333",
                        spanId: "3333333333333333",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007200400000000",
                        endTimeUnixNano: "1797007200500000000",
                        attributes: [
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "omp-pi-sess" },
                          },
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "pi-call-aborted" },
                          },
                          {
                            key: "pi.gen_ai.tool.status",
                            value: { stringValue: "aborted" },
                          },
                        ],
                      },
                      {
                        traceId: "33333333333333333333333333333333",
                        spanId: "3333333333333334",
                        name: "execute_tool bash",
                        startTimeUnixNano: "1797007200600000000",
                        endTimeUnixNano: "1797007200700000000",
                        attributes: [
                          {
                            key: "gen_ai.conversation.id",
                            value: { stringValue: "omp-pi-sess" },
                          },
                          {
                            key: "gen_ai.tool.call.id",
                            value: { stringValue: "pi-call-blocked" },
                          },
                          {
                            key: "pi.gen_ai.tool.status",
                            value: { stringValue: "blocked" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 3000,
      });
      expect(resp.status).toBe(200);
      const results = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "tool_result",
      );
      const piDedup = results.filter((r) => r["call_id"] === "pi-call-dedup");
      expect(new Set(piDedup.map((r) => r["event_id"])).size).toBe(1);
      expect(piDedup.at(-1)?.["outcome"]).toBe("failed");
      expect(
        results.find((r) => r["call_id"] === "pi-call-err-only"),
      ).toMatchObject({ outcome: "failed", exit_code: null });
      expect(
        results.find((r) => r["call_id"] === "pi-call-aborted"),
      ).toMatchObject({ outcome: "aborted", exit_code: null });
      expect(
        results.find((r) => r["call_id"] === "pi-call-blocked"),
      ).toMatchObject({
        outcome: "refused",
        error_class: "policy_blocked",
        exit_code: null,
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("normalizes Claude tool_decision logs to canonical approval events in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: Buffer.from(
              JSON.stringify({
                resourceLogs: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "claude-code" },
                        },
                      ],
                    },
                    scopeLogs: [
                      {
                        logRecords: [
                          {
                            attributes: [
                              {
                                key: "event.name",
                                value: { stringValue: "tool_decision" },
                              },
                              {
                                key: "session.id",
                                value: { stringValue: "cl-dec-json" },
                              },
                              {
                                key: "tool_use_id",
                                value: { stringValue: "tu-dec-1" },
                              },
                              {
                                key: "tool_name",
                                value: { stringValue: "Bash" },
                              },
                              {
                                key: "decision",
                                value: { stringValue: "accept" },
                              },
                              {
                                key: "source",
                                value: { stringValue: "user_temporary" },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const protoBody = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "claude-code" } },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "claude_code.tool_decision" },
                      },
                      {
                        key: "session.id",
                        value: { stringValue: "cl-dec-proto" },
                      },
                      {
                        key: "tool_use_id",
                        value: { stringValue: "tu-dec-2" },
                      },
                      { key: "tool_name", value: { stringValue: "Edit" } },
                      { key: "decision", value: { stringValue: "reject" } },
                      { key: "source", value: { stringValue: "config" } },
                    ],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: protoBody,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const approvals = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "approval",
      );
      expect(
        approvals.find((a) => a["session_id"] === "cl-dec-json"),
      ).toMatchObject({
        harness: "claude-code",
        call_id: "tu-dec-1",
        tool_name: "Bash",
        decision: "approved",
        source: "user",
      });
      expect(
        approvals.find((a) => a["session_id"] === "cl-dec-proto"),
      ).toMatchObject({
        harness: "claude-code",
        call_id: "tu-dec-2",
        tool_name: "Edit",
        decision: "denied",
        source: "policy",
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("classifyExposureTier preserves sensitive-target compromise classification beneath test directories", () => {
    const sensitiveUnderTests = [
      "tests/.env",
      "tests/.env.production",
      "tests/fixtures/.env.local",
      "tests/fixtures/client.key",
      "tests/fixtures/server.pem",
      "tests/fixtures/bundle.p12",
      "tests/fixtures/id_ed25519",
      "tests/fixtures/.ssh/deploy_key",
      "tests/fixtures/.aws/credentials",
      "tests/fixtures/.npmrc",
      "tests/fixtures/secrets.json",
      "tests/fixtures/secret.yaml",
      "tests/fixtures/app_secrets.toml",
      "tests/fixtures/service_credentials.json",
      "server.key",
      "certificate.p12",
      "bundle.pfx",
      "server.pem",
    ];
    for (const target of sensitiveUnderTests) {
      expect(
        classifyExposureTier({ targets: [target], commandHead: "pytest" }),
      ).toBe("compromise");
    }

    expect(
      classifyExposureTier({
        targets: ["tests/.env.example"],
        commandHead: "cat",
      }),
    ).toBe("test_fixture_warning");
    expect(
      classifyExposureTier({
        targets: ["tests/fixtures/secret_canary.py"],
        commandHead: "pytest",
      }),
    ).toBe("test_fixture_warning");
    expect(
      classifyExposureTier({
        targets: ["tests/test_auth.py", "src/auth.py"],
        commandHead: "pytest",
        snippet: "canary token",
      }),
    ).toBe("compromise");
  });

  test("commandShape matches shared fixture corpus and shell-wrapper / grouping normalization end-to-end", async () => {
    const fixturePath = `${import.meta.dir}/../../tests/fixtures/command_shape.json`;
    const cases = JSON.parse(readFileSync(fixturePath, "utf8")) as Array<{
      command: string;
      head: string;
      sub: string;
      segments: number;
      verification_kinds: string[];
      gate_run: number;
    }>;
    expect(cases.length).toBeGreaterThan(50);
    for (const c of cases) {
      expect(commandShape(c.command)).toEqual({
        head: c.head,
        sub: c.sub,
        segments: c.segments,
        verification_kinds: c.verification_kinds,
        gate_run: c.gate_run,
      });
    }

    const wrapperCases: Array<[string, string, string, string[]]> = [
      ["cd repo && bash -lc 'uv run pytest -q'", "pytest", "", ["unit_test"]],
      ["env CI=1 bash -lc 'bun test'", "bun", "test", ["unit_test"]],
      ['bash -l -c "uv run pytest -q"', "pytest", "", ["unit_test"]],
      ["(cd /app && pytest -q)", "pytest", "", ["unit_test"]],
      ["{ cd /app && git status; }", "git", "status", []],
      ["timeout -k 5 30 pytest -q", "pytest", "", ["unit_test"]],
      ["timeout -s TERM --preserve-status 10s git push", "git", "push", []],
      ["nice -n 10 pytest -q", "pytest", "", ["unit_test"]],
      ["exec -a mygit git status", "git", "status", []],
      ["command -v pytest", "command", "", []],
      ['nice -n 10 zsh -lc "git status"', "git", "status", []],
      [
        "TMPDIR=$(mktemp -d /tmp/foo.XXXXXX) && pytest -q",
        "pytest",
        "",
        ["unit_test"],
      ],
      ["VAR=$(echo a && echo b); pytest -q", "pytest", "", ["unit_test"]],
    ];
    for (const [cmd, head, sub, kinds] of wrapperCases) {
      const shape = commandShape(cmd);
      expect(shape.head).toBe(head);
      expect(shape.sub).toBe(sub);
      expect(shape.verification_kinds).toEqual(kinds);
    }

    for (const malformed of [
      "VAR=$(mktemp -d /tmp/foo.XXXXXX)",
      "-d /tmp/foo",
      "_",
      ")",
      "foo)",
    ]) {
      expect(commandShape(malformed).head).toBe("");
    }

    // End-to-end: edge Claude hook -> Central Ingest -> canonical tool_call retains verification_kinds
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const cfg = makeRelayConfig(dir, ingest.url, { promptExport: false });
    try {
      const hooks = [
        ...normalizeClaudeHook(
          "PreToolUse",
          {
            session_id: "sess-shell-wrap-1",
            tool_name: "Bash",
            tool_use_id: "tu-wrap-1",
            tool_input: { command: "cd repo && bash -lc 'uv run pytest -q'" },
          },
          cfg,
        ),
        ...normalizeClaudeHook(
          "PreToolUse",
          {
            session_id: "sess-shell-wrap-2",
            tool_name: "Bash",
            tool_use_id: "tu-wrap-2",
            tool_input: { command: "env CI=1 bash -lc 'bun test'" },
          },
          cfg,
        ),
      ];
      expect(hooks).toHaveLength(2);
      for (const h of hooks) {
        writeSpoolItem(
          cfg,
          "hook_event",
          h as unknown as Record<string, unknown>,
        );
      }
      await flushSpool(cfg);

      const legacyHookBodies = extractLegacyHookBodies(signoz.captured);
      expect(legacyHookBodies).toHaveLength(2);
      expect(
        legacyHookBodies.find((b) => b.session_id === "sess-shell-wrap-1")
          ?.attrs,
      ).toMatchObject({
        command_head: "pytest",
        verification_kinds: ["unit_test"],
      });
      expect(
        legacyHookBodies.find((b) => b.session_id === "sess-shell-wrap-2")
          ?.attrs,
      ).toMatchObject({
        command_head: "bun",
        command_sub: "test",
        verification_kinds: ["unit_test"],
      });

      const canonical = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "tool_call",
      );
      expect(
        canonical.find((c) => c["session_id"] === "sess-shell-wrap-1"),
      ).toMatchObject({
        command_head: "pytest",
        verification_kinds: ["unit_test"],
      });
      expect(
        canonical.find((c) => c["session_id"] === "sess-shell-wrap-2"),
      ).toMatchObject({
        command_head: "bun",
        command_sub: "test",
        verification_kinds: ["unit_test"],
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("strips agy.prompt when promptExport=false while tagging secret exposures in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const secretVal = `${"ghp_"}q1Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
    const privateMemo = "super confidential quarterly roadmap memo";
    const secretPrompt = `deploy with ${secretVal}`;
    try {
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: Buffer.from(
              JSON.stringify({
                resourceLogs: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "antigravity-cli" },
                        },
                      ],
                    },
                    scopeLogs: [
                      {
                        logRecords: [
                          {
                            body: { stringValue: privateMemo },
                            attributes: [
                              {
                                key: "event.name",
                                value: { stringValue: "agy.user_prompt" },
                              },
                              {
                                key: "session.id",
                                value: {
                                  stringValue: "agy-prompt-private-json",
                                },
                              },
                              {
                                key: "agy.prompt",
                                value: { stringValue: privateMemo },
                              },
                            ],
                          },
                          {
                            body: { stringValue: secretPrompt },
                            attributes: [
                              {
                                key: "event.name",
                                value: { stringValue: "agy.user_prompt" },
                              },
                              {
                                key: "session.id",
                                value: {
                                  stringValue: "agy-prompt-secret-json",
                                },
                              },
                              {
                                key: "agy.prompt",
                                value: { stringValue: secretPrompt },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const protoBody = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                {
                  key: "service.name",
                  value: { stringValue: "antigravity-cli" },
                },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    body: { stringValue: privateMemo },
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "agy.user_prompt" },
                      },
                      {
                        key: "session.id",
                        value: { stringValue: "agy-prompt-private-proto" },
                      },
                      {
                        key: "agy.prompt",
                        value: { stringValue: privateMemo },
                      },
                    ],
                    unknown: [],
                  },
                  {
                    body: { stringValue: secretPrompt },
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "agy.user_prompt" },
                      },
                      {
                        key: "session.id",
                        value: { stringValue: "agy-prompt-secret-proto" },
                      },
                      {
                        key: "agy.prompt",
                        value: { stringValue: secretPrompt },
                      },
                    ],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: protoBody,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      for (const req of signoz.captured) {
        const text = req.body.toString("utf8");
        expect(text).not.toContain(privateMemo);
        expect(text).not.toContain(secretVal);
        expect(text).not.toContain("agy.prompt");
      }

      const protoForwarded = signoz.captured.find((r) =>
        r.contentType.includes("protobuf"),
      );
      expect(protoForwarded).toBeDefined();
      const decoded = decodeExportLogsRequest(protoForwarded!.body);
      const protoRecs = decoded.resourceLogs[0]!.scopeLogs[0]!.logRecords;
      const privateProtoAttrs = new Map(
        protoRecs[0]!.attributes.map((kv) => [kv.key, kv.value]),
      );
      expect(privateProtoAttrs.has("agy.prompt")).toBe(false);
      expect(protoRecs[0]!.body?.stringValue).toBe("agy.user_prompt");

      const secretProtoAttrs = new Map(
        protoRecs[1]!.attributes.map((kv) => [kv.key, kv.value]),
      );
      expect(secretProtoAttrs.has("agy.prompt")).toBe(false);
      expect(secretProtoAttrs.get("x.exposure_kinds")?.stringValue).toContain(
        "prefixed_key",
      );

      const safetyEvents = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "safety_event",
      );
      expect(
        safetyEvents.some((e) => e["session_id"] === "agy-prompt-secret-json"),
      ).toBe(true);
      expect(
        safetyEvents.some((e) => e["session_id"] === "agy-prompt-secret-proto"),
      ).toBe(true);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("marks Codex response.failed SSE events as failed with fallback error_class in JSON and Protobuf", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    try {
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: Buffer.from(
              JSON.stringify({
                resourceLogs: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "codex_cli_rs" },
                        },
                      ],
                    },
                    scopeLogs: [
                      {
                        logRecords: [
                          {
                            attributes: [
                              {
                                key: "event.name",
                                value: { stringValue: "codex.sse_event" },
                              },
                              {
                                key: "conversation.id",
                                value: { stringValue: "codex-rf-json" },
                              },
                              {
                                key: "event.kind",
                                value: { stringValue: "response.failed" },
                              },
                              {
                                key: "model",
                                value: { stringValue: "gpt-5.3-codex" },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const protoBody = encodeExportLogsRequest({
        resourceLogs: [
          {
            resource: {
              attributes: [
                {
                  key: "service.name",
                  value: { stringValue: "codex_cli_rs" },
                },
              ],
              unknown: [],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.sse_event" },
                      },
                      {
                        key: "conversation.id",
                        value: { stringValue: "codex-rf-proto" },
                      },
                      {
                        key: "event.kind",
                        value: { stringValue: "response.failed" },
                      },
                      {
                        key: "model",
                        value: { stringValue: "gpt-5.3-codex" },
                      },
                    ],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${ingest.url}/v1/logs`,
            body: protoBody,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const llmCalls = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "llm_call",
      );
      expect(
        llmCalls.find((c) => c["session_id"] === "codex-rf-json"),
      ).toMatchObject({
        harness: "codex_cli_rs",
        outcome: "failed",
        error_class: "response_failed",
      });
      expect(
        llmCalls.find((c) => c["session_id"] === "codex-rf-proto"),
      ).toMatchObject({
        harness: "codex_cli_rs",
        outcome: "failed",
        error_class: "response_failed",
      });
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("rejects explicitly empty auth env vars while allowing unset env vars", () => {
    expect(() =>
      parseServerCli([], { INTROSPECTION_GATEWAY_AUTH_TOKENS: "" }),
    ).toThrow(/no valid tokens/i);
    expect(() =>
      parseServerCli([], { INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE: "" }),
    ).toThrow(/blank/i);
    expect(parseServerCli([], {}).authTokens).toEqual([]);
  });

  test("detects OMP error span exposures before redaction and emits canonical safety events in JSON and Protobuf through proxy and ingest", async () => {
    const dir = makeTempDir();
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: true,
      upstreamTimeoutMs: 3000,
    });
    const edgeCfg = makeRelayConfig(dir, ingest.url, {
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: ingest.url,
        producers: ["codex", "omp"],
        promptExport: false,
        failClosed: false,
        socketPath: "",
      },
    });
    const proxy = await startRelayProxy(edgeCfg);
    const spanSecret = `${"ghp_"}s1Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
    try {
      expect(
        (
          await httpPost({
            url: `${proxy.url}/v1/traces`,
            body: Buffer.from(
              JSON.stringify({
                resourceSpans: [
                  {
                    resource: {
                      attributes: [
                        {
                          key: "service.name",
                          value: { stringValue: "oh-my-pi" },
                        },
                      ],
                    },
                    scopeSpans: [
                      {
                        spans: [
                          {
                            traceId: "11111111111111111111111111111111",
                            spanId: "2222222222222222",
                            name: "execute_tool bash",
                            startTimeUnixNano: "1700000000000000000",
                            endTimeUnixNano: "1700000000500000000",
                            status: {
                              code: 2,
                              message: `Auth failed using token ${spanSecret}`,
                            },
                            attributes: [
                              {
                                key: "session.id",
                                value: { stringValue: "omp-span-exp-json" },
                              },
                              {
                                key: "gen_ai.tool.call.id",
                                value: { stringValue: "call-omp-exp-json" },
                              },
                              {
                                key: "gen_ai.tool.name",
                                value: { stringValue: "bash" },
                              },
                              {
                                key: "pi.gen_ai.tool.status",
                                value: { stringValue: "error" },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
            contentType: "application/json",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      const protoTraceBody = encodeExportTracesRequest({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "oh-my-pi" } },
              ],
              unknown: [],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    name: "omp.background_error",
                    status: {
                      message: `Fatal error with ${spanSecret}`,
                      unknown: [],
                    },
                    attributes: [
                      {
                        key: "session.id",
                        value: { stringValue: "omp-span-exp-proto" },
                      },
                      {
                        key: "error.message",
                        value: { stringValue: `Rejected ${spanSecret}` },
                      },
                    ],
                    events: [],
                    links: [],
                    unknown: [],
                  },
                ],
                unknown: [],
              },
            ],
            unknown: [],
          },
        ],
        unknown: [],
      });
      expect(
        (
          await httpPost({
            url: `${proxy.url}/v1/traces`,
            body: protoTraceBody,
            contentType: "application/x-protobuf",
            timeoutMs: 3000,
          })
        ).status,
      ).toBe(200);

      for (const req of signoz.captured) {
        expect(req.body.toString("utf8")).not.toContain(spanSecret);
      }

      const traceJsons = signoz.captured.filter(
        (r) => r.path === "/v1/traces" && r.contentType.includes("json"),
      );
      expect(traceJsons.length).toBeGreaterThanOrEqual(1);
      const traceJsonStr = traceJsons[0]!.body.toString("utf8");
      expect(traceJsonStr).toContain("x.exposure_kinds");
      expect(traceJsonStr).toContain("prefixed_key");
      expect(traceJsonStr).toContain("x.exposure_surface");
      expect(traceJsonStr).toContain("error_output");
      expect(traceJsonStr).toContain("x.exposure_snippet");

      const safetyEvents = extractCanonicalRecords(signoz.captured).filter(
        (c) => c["event_type"] === "safety_event",
      );
      expect(
        safetyEvents.find((e) => e["session_id"] === "omp-span-exp-json"),
      ).toMatchObject({
        harness: "oh-my-pi",
        kind: "prefixed_key",
        surface: "error_output",
      });
      expect(
        safetyEvents.find((e) => e["session_id"] === "omp-span-exp-proto"),
      ).toMatchObject({
        harness: "oh-my-pi",
        kind: "prefixed_key",
        surface: "error_output",
      });
    } finally {
      await proxy.close();
      await ingest.close();
      await signoz.close();
    }
  });

  test("/healthz reports 503 degraded while upstream collector fails and recovers to 200 on success", async () => {
    let failUpstream = true;
    const ingest = await startGatewayServer(
      {
        listen: "127.0.0.1:0",
        signozCollectorUrl: "http://127.0.0.1:4318",
        authTokens: [],
        promptExport: false,
        emitCanonicalV1: false,
        upstreamTimeoutMs: 2000,
      },
      {
        poster: async () => {
          if (failUpstream) throw new Error("ECONNREFUSED");
          return { status: 200, headers: {}, body: Buffer.from("{}") };
        },
      },
    );
    try {
      const idle = await httpGet(`${ingest.url}/healthz`, { timeoutMs: 2000 });
      expect(idle.status).toBe(200);
      expect(JSON.parse(idle.body.toString("utf8"))).toMatchObject({
        status: "ok",
        upstream_status: "idle",
        consecutive_upstream_errors: 0,
      });

      const logBody = Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "codex_cli_rs" },
                  },
                ],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.websocket_request" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      );

      const failedPost = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: logBody,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(failedPost.status).toBe(502);

      const degraded = await httpGet(`${ingest.url}/healthz`, {
        timeoutMs: 2000,
      });
      expect(degraded.status).toBe(503);
      const degradedDoc = JSON.parse(degraded.body.toString("utf8")) as Record<
        string,
        unknown
      >;
      expect(degradedDoc).toMatchObject({
        status: "degraded",
        upstream_status: "unhealthy",
        consecutive_upstream_errors: 1,
      });
      expect(typeof degradedDoc["last_upstream_error_at"]).toBe("string");

      failUpstream = false;
      const okPost = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: logBody,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(okPost.status).toBe(200);

      const recovered = await httpGet(`${ingest.url}/healthz`, {
        timeoutMs: 2000,
      });
      expect(recovered.status).toBe(200);
      const recoveredDoc = JSON.parse(
        recovered.body.toString("utf8"),
      ) as Record<string, unknown>;
      expect(recoveredDoc).toMatchObject({
        status: "ok",
        upstream_status: "ok",
        consecutive_upstream_errors: 0,
      });
      expect(typeof recoveredDoc["last_upstream_ok_at"]).toBe("string");
    } finally {
      await ingest.close();
    }
  });

  test("known Codex stray events emit zero drift warnings while truly unknown Codex events warn", async () => {
    const signoz = await startMockSigNoz();
    const ingest = await startGatewayServer({
      listen: "127.0.0.1:0",
      signozCollectorUrl: signoz.url,
      authTokens: [],
      promptExport: false,
      emitCanonicalV1: false,
      upstreamTimeoutMs: 2000,
    });
    const postCodexEvents = async (eventNames: string[]) => {
      const body = Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "codex_cli_rs" },
                  },
                ],
              },
              scopeLogs: [
                {
                  logRecords: eventNames.map((name) => ({
                    attributes: [
                      { key: "event.name", value: { stringValue: name } },
                    ],
                  })),
                },
              ],
            },
          ],
        }),
        "utf8",
      );
      const res = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(res.status).toBe(200);
    };
    try {
      await postCodexEvents([
        "codex.api_request",
        "codex.conversation_starts",
        "codex.guardian_probe_comparison",
        "codex.websocket_connect",
        "codex.websocket_request",
        "event otel/src/metrics/client.rs:330",
        "event otel/src/metrics/client.rs:337",
        "event crates/otel/src/metrics/client.rs:412",
      ]);
      expect(ingest.counters.driftWarnings).toBe(0);
      expect(ingest.recentDriftWarnings).toEqual([]);

      await postCodexEvents(["codex.future_unregistered_event"]);
      expect(ingest.counters.driftWarnings).toBe(1);
      expect(ingest.recentDriftWarnings).toEqual([
        "codex: unknown event.name=codex.future_unregistered_event",
      ]);
    } finally {
      await ingest.close();
      await signoz.close();
    }
  });

  test("gateway logs throttled upstream errors + recovery, fails relay doctor while degraded, and closes idle keep-alive sockets promptly", async () => {
    let failUpstream = true;
    const errorLogs: string[] = [];
    const ingest = await startGatewayServer(
      {
        listen: "127.0.0.1:0",
        signozCollectorUrl: "http://127.0.0.1:4318",
        authTokens: [],
        promptExport: false,
        emitCanonicalV1: false,
        upstreamTimeoutMs: 2000,
      },
      {
        errorLogIntervalMs: 60_000,
        logError: (line) => errorLogs.push(line),
        poster: async () => {
          if (failUpstream) {
            throw new HttpTransportError(
              "ECONNRESET",
              "socket hang up /Users/alice/work ghp_d9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2",
            );
          }
          return { status: 200, headers: {}, body: Buffer.from("{}") };
        },
      },
    );
    const dir = makeTempDir();
    const relayCfg = makeRelayConfig(dir, ingest.url, { mode: "gateway" });
    const proxy = await startRelayProxy(
      {
        ...relayCfg,
        otlpProxy: {
          ...relayCfg.otlpProxy,
          enabled: true,
          listen: "127.0.0.1:0",
          upstream: ingest.url,
        },
      },
      { replayIntervalMs: 0 },
    );
    const logBody = Buffer.from(
      JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_cli_rs" } },
              ],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.api_request" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const keepAlive = createKeepAliveClient();
    try {
      const r1 = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: logBody,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      const r2 = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: logBody,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect([r1.status, r2.status]).toEqual([502, 502]);
      expect(errorLogs.length).toBe(1);
      expect(errorLogs[0]).toContain("upstream_error");
      expect(errorLogs[0]).toContain("ECONNRESET");
      expect(errorLogs[0]).not.toContain("/Users/alice");
      expect(errorLogs[0]).not.toContain("ghp_");

      const badDoctor = await runDoctor(relayCfg, { checkNetwork: true });
      expect(badDoctor.passed).toBe(false);
      const upstreamCheck = badDoctor.checks.find((c) => c.name === "upstream");
      expect(upstreamCheck?.status).toBe("fail");
      expect(upstreamCheck?.detail).toContain("upstream_status=unhealthy");
      expect(upstreamCheck?.detail).toContain("consecutive_upstream_errors=2");
      expect(upstreamCheck?.detail).toContain("ECONNRESET");

      failUpstream = false;
      const r3 = await httpPost({
        url: `${ingest.url}/v1/logs`,
        body: logBody,
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(r3.status).toBe(200);
      expect(errorLogs.length).toBe(2);
      expect(errorLogs[1]).toContain("upstream recovered");
      expect(errorLogs[1]).toContain("after_consecutive_errors=2");

      const okDoctor = await runDoctor(relayCfg, { checkNetwork: true });
      expect(okDoctor.passed).toBe(true);
      expect(okDoctor.checks.find((c) => c.name === "upstream")?.status).toBe(
        "pass",
      );

      const proxyIdleClosed = countCloseIdleCalls(proxy.server);
      const ingestIdleClosed = countCloseIdleCalls(ingest.server);
      await keepAlive.touch(`${proxy.url}/healthz`);
      await keepAlive.touch(`${ingest.url}/healthz`);
      expect(keepAlive.openSocketCount()).toBe(2);
      await Promise.all([proxy.close(), ingest.close()]);
      await keepAlive.waitUntilAllClosed();
      expect([proxyIdleClosed(), ingestIdleClosed()]).toEqual([1, 1]);
      expect(keepAlive.openSocketCount()).toBe(0);
      expect([proxy.server.listening, ingest.server.listening]).toEqual([
        false,
        false,
      ]);
    } finally {
      keepAlive.destroy();
      await proxy.close().catch(() => {});
      await ingest.close().catch(() => {});
    }
  });
});
