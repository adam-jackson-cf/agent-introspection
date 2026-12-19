import { describe, expect, test } from "bun:test";
import { normalizeClaudeHook } from "./capture/claude";
import { assertLoopbackListen, loadRelayConfig } from "../protocol/config";
import { matchesNoProxy } from "../protocol/http-client";
import {
  decodeExportLogsRequest,
  decodeExportMetricsRequest,
  decodeExportTracesRequest,
  encodeExportLogsRequest,
  encodeExportMetricsRequest,
  encodeExportTracesRequest,
  WIRE_VARINT,
} from "../protocol/otlp-proto";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpMetricsJson,
  scrubOtlpMetricsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
} from "../protocol/otlp-scrub";

const SECRET_CANARIES: ReadonlyArray<[string, string]> = [
  [
    `${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
    "k9Mp2qR7vN4bL8zW1cFh",
  ],
  [
    `${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`,
    "k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2",
  ],
  [`${"AKIA"}W3M5N7P2Q4R6S2T4`, "W3M5N7P2Q4R6S2T4"],
  ["postgres://admin:SecretPass99@db.internal:5432/app", "SecretPass99"],
  [
    "Authorization: Bearer CanaryBearerToken987654321",
    "CanaryBearerToken987654321",
  ],
  [
    "curl -u svcuser:CanaryBasicPass99 https://api.example.com",
    "CanaryBasicPass99",
  ],
  [
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkxMjM0NTYifQ.CanaryJwtSig12345678",
    "CanaryJwtSig12345678",
  ],
  ['password="xK9mP2qR7vN4bL8zW1cF"', "xK9mP2qR7vN4bL8zW1cF"],
  [
    [
      "-----BEGIN RSA ",
      "PRIVATE KEY-----\nMIIEpAIBAAKCAQEA9kLmNoPqRsTuVwXyZ0123456789AbCdEfGh\n-----END RSA ",
      "PRIVATE KEY-----",
    ].join(""),
    "MIIEpAIBAAKCAQEA9kLmNoPqRsTuVwXyZ0123456789AbCdEfGh",
  ],
];

describe("edge security & scrubbing", () => {
  test("strips raw payloads and secret canaries across claude-code hooks", () => {
    const cfg = loadRelayConfig({
      configPath: "/nonexistent/relay.toml",
      env: {},
      home: "/Users/alice",
    });
    for (const [sample, forbidden] of SECRET_CANARIES) {
      const records = normalizeClaudeHook(
        "PreToolUse",
        {
          session_id: "sess-sec-1",
          tool_use_id: "tu-1",
          tool_name: "Bash",
          cwd: "/Users/alice/Projects/app",
          tool_input: {
            command: sample.startsWith("curl ") ? sample : `echo ${sample}`,
            content: "RAW_FILE_CONTENT_NEVER_LEAK",
            old_string: "OLD_SOURCE_NEVER_LEAK",
            new_string: "NEW_SOURCE_NEVER_LEAK",
          },
        },
        cfg,
      );
      const wire = JSON.stringify(records);
      expect(wire).not.toContain(forbidden);
      expect(wire).not.toContain("RAW_FILE_CONTENT_NEVER_LEAK");
      expect(wire).not.toContain("OLD_SOURCE_NEVER_LEAK");
      expect(wire).not.toContain("NEW_SOURCE_NEVER_LEAK");
      expect(wire).not.toContain("/Users/alice");
      const attrs = records[0]?.["attrs"] as Record<string, unknown>;
      expect(attrs["arguments_hash"]).toBeTruthy();
      expect(attrs["workdir"]).toBe("~/Projects/app");
      expect(Array.isArray(attrs["exposure_kinds"])).toBe(true);
    }
  });

  test("rejects non-loopback proxy listen addresses", () => {
    expect(() => assertLoopbackListen("0.0.0.0:4319")).toThrow();
    expect(() => assertLoopbackListen("192.168.1.50:4319")).toThrow();
    expect(() => assertLoopbackListen("telemetry.corp:4319")).toThrow();
    expect(assertLoopbackListen("127.0.0.1:4319")).toEqual({
      host: "127.0.0.1",
      port: 4319,
    });
    expect(assertLoopbackListen("[::1]:4319")).toEqual({
      host: "::1",
      port: 4319,
    });
  });

  test("protobuf codec preserves unknown fields and scrubs codex.tool_result", () => {
    const secret = `${"sk-"}p2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const rawArgs = JSON.stringify({
      cmd: `curl -H "Authorization: Bearer ${secret}" https://api.corp/v1/items`,
      workdir: "/Users/alice/Projects/acme",
      path: "/Users/alice/Projects/acme/.env",
    });
    const rawOutput = `Process exited with code 1\nRuntimeError: token ${secret} rejected for alice@corp.com`;

    const encoded = encodeExportLogsRequest({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "codex_cli_rs" } },
            ],
            unknown: [
              { fieldNumber: 2, wireType: WIRE_VARINT, raw: Buffer.from([7]) },
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  body: { stringValue: rawArgs },
                  eventName: "codex.tool_result",
                  attributes: [
                    {
                      key: "event.name",
                      value: { stringValue: "codex.tool_result" },
                    },
                    { key: "call_id", value: { stringValue: "call-proto-1" } },
                    {
                      key: "tool_name",
                      value: { stringValue: "exec_command" },
                    },
                    { key: "success", value: { stringValue: "false" } },
                    { key: "arguments", value: { stringValue: rawArgs } },
                    { key: "output", value: { stringValue: rawOutput } },
                    { key: "api_key", value: { stringValue: secret } },
                  ],
                  unknown: [
                    {
                      fieldNumber: 2,
                      wireType: WIRE_VARINT,
                      raw: Buffer.from([9]),
                    },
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

    const { body, stats } = scrubOtlpLogsProtobuf(encoded, {
      hostId: "laptop-proto",
      promptExport: false,
    });
    expect(stats.recordsProcessed).toBe(1);
    expect(stats.fieldsStripped).toBeGreaterThanOrEqual(3);
    expect(body.toString("utf8")).not.toContain(secret);
    expect(body.toString("utf8")).not.toContain("alice@corp.com");
    expect(body.toString("utf8")).not.toContain("/Users/alice");

    const decoded = decodeExportLogsRequest(body);
    expect(decoded.resourceLogs[0]!.resource!.unknown.length).toBe(1);
    const lr = decoded.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
    expect(lr.unknown.length).toBe(1);
    const attrMap = new Map(lr.attributes.map((a) => [a.key, a.value]));
    expect(attrMap.has("arguments")).toBe(false);
    expect(attrMap.has("output")).toBe(false);
    expect(attrMap.has("api_key")).toBe(false);
    expect(attrMap.get("x.workdir")?.stringValue).toBe("~/Projects/acme");
    expect(attrMap.get("x.exit_code")?.doubleValue).toBe(1);
    expect(attrMap.get("x.exposure_kinds")?.stringValue).toContain(
      "prefixed_key",
    );
  });

  test("protobuf traces scrubber strips home paths, secrets, and raw tool args", () => {
    const secret = `${"ghp_"}t2Qr7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2W9k`;
    const encoded = encodeExportTracesRequest({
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
                  name: "execute_tool /Users/bob/repo/script.sh",
                  status: { message: `Error: leaked ${secret}`, unknown: [] },
                  attributes: [
                    {
                      key: "gen_ai.tool.call.arguments",
                      value: { stringValue: `secret=${secret}` },
                    },
                    { key: "gen_ai.tool.name", value: { stringValue: "bash" } },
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

    const { body } = scrubOtlpTracesProtobuf(encoded, {
      hostId: "laptop-trace",
      promptExport: false,
    });
    expect(body.toString("utf8")).not.toContain(secret);
    expect(body.toString("utf8")).not.toContain("/Users/bob");
    const decoded = decodeExportTracesRequest(body);
    expect(decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.name).toBe(
      "execute_tool ~/repo/script.sh",
    );
  });

  test("JSON scrubber strips prompt text when promptExport is false", () => {
    const { body } = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: { stringValue: "raw user prompt text" },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "user_prompt" },
                        },
                        {
                          key: "prompt",
                          value: { stringValue: "secret user prompt" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ),
      { hostId: "h1", promptExport: false },
    );
    expect(body.toString("utf8")).not.toContain("secret user prompt");
  });

  test("scrubs resource-level credentials and home paths in JSON and protobuf OTLP", () => {
    const jsonRes = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  {
                    key: "api_key",
                    value: { stringValue: "sk-proj-ResourceLeakSecret12345" },
                  },
                  {
                    key: "cwd",
                    value: { stringValue: "/Users/alice/Projects/secret" },
                  },
                ],
              },
              scopeLogs: [],
            },
          ],
        }),
      ),
      { hostId: "h1", promptExport: false },
    );
    expect(jsonRes.body.toString("utf8")).not.toContain(
      "ResourceLeakSecret12345",
    );
    expect(jsonRes.body.toString("utf8")).not.toContain("/Users/alice");
    expect(jsonRes.body.toString("utf8")).toContain("~/Projects/secret");

    const protoIn = encodeExportLogsRequest({
      resourceLogs: [
        {
          resource: {
            attributes: [
              {
                key: "api_key",
                value: { stringValue: "ghp_ProtoResourceLeak1234567890" },
              },
              {
                key: "process.executable.path",
                value: { stringValue: "/Users/bob/.local/bin/codex" },
              },
            ],
            unknown: [],
          },
          scopeLogs: [],
          unknown: [],
        },
      ],
      unknown: [],
    });
    const protoRes = scrubOtlpLogsProtobuf(protoIn, {
      hostId: "h2",
      promptExport: false,
    });
    expect(protoRes.body.toString("utf8")).not.toContain(
      "ProtoResourceLeak1234567890",
    );
    expect(protoRes.body.toString("utf8")).not.toContain("/Users/bob");
    expect(protoRes.body.toString("utf8")).toContain("~/.local/bin/codex");
  });

  test("recursively scrubs nested kvlist/array attributes, non-string prompt bodies, and span exception events", () => {
    const nestedSecret = `${"sk-"}n2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const jsonLog = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: {
                        kvlistValue: {
                          values: [
                            {
                              key: "prompt",
                              value: {
                                stringValue: "STRUCTURED_SECRET_PROMPT",
                              },
                            },
                          ],
                        },
                      },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "user_prompt" },
                        },
                        {
                          key: "meta",
                          value: {
                            kvlistValue: {
                              values: [
                                {
                                  key: "api_key",
                                  value: { stringValue: nestedSecret },
                                },
                                {
                                  key: "items",
                                  value: {
                                    arrayValue: {
                                      values: [
                                        {
                                          stringValue: `leaked ${nestedSecret} in /Users/alice/app`,
                                        },
                                      ],
                                    },
                                  },
                                },
                              ],
                            },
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
      ),
      { hostId: "h1", promptExport: false },
    );
    const outLog = jsonLog.body.toString("utf8");
    expect(outLog).not.toContain("STRUCTURED_SECRET_PROMPT");
    expect(outLog).not.toContain(nestedSecret);
    expect(outLog).not.toContain("/Users/alice");
    expect(outLog).toContain("~/app");

    const stackSecret = `${"ghp_"}s2Qr7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2W9k`;
    const jsonTrace = scrubOtlpTracesJson(
      Buffer.from(
        JSON.stringify({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    {
                      name: "tool",
                      attributes: [],
                      events: [
                        {
                          name: `exception ${stackSecret}`,
                          attributes: [
                            {
                              key: "exception.stacktrace",
                              value: {
                                stringValue: `Traceback /Users/bob/secret.py ${stackSecret}`,
                              },
                            },
                            {
                              key: "exception.message",
                              value: { stringValue: `boom ${stackSecret}` },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ),
      { hostId: "h1", promptExport: false },
    );
    expect(jsonTrace.body.toString("utf8")).not.toContain(stackSecret);
    expect(jsonTrace.body.toString("utf8")).not.toContain(
      "exception.stacktrace",
    );

    const protoTraceIn = encodeExportTracesRequest({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  name: "tool",
                  attributes: [],
                  events: [
                    {
                      name: "exception",
                      attributes: [
                        {
                          key: "exception.stacktrace",
                          value: { stringValue: `trace ${stackSecret}` },
                        },
                        {
                          key: "detail",
                          value: { stringValue: `/Users/bob ${stackSecret}` },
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
        },
      ],
      unknown: [],
    });
    const protoTraceOut = scrubOtlpTracesProtobuf(protoTraceIn, {
      hostId: "h2",
      promptExport: false,
    });
    expect(protoTraceOut.body.toString("utf8")).not.toContain(stackSecret);
    const decodedTrace = decodeExportTracesRequest(protoTraceOut.body);
    const evAttrs =
      decodedTrace.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.events![0]!
        .attributes;
    expect(evAttrs.some((kv) => kv.key === "exception.stacktrace")).toBe(false);
  });

  test("scrubs base64 JSON bytesValue and raw Protobuf bytesValue secrets", () => {
    const b64Secret = `${"sk-"}b2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const encodedStr = Buffer.from(
      `token=${b64Secret} at /Users/alice/app`,
      "utf8",
    ).toString("base64");
    const jsonOut = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "payload_bytes",
                          value: { bytesValue: encodedStr },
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
      { hostId: "h-b64", promptExport: false },
    );
    const parsed = JSON.parse(jsonOut.body.toString("utf8")) as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{
            attributes: Array<{ key: string; value: { bytesValue?: string } }>;
          }>;
        }>;
      }>;
    };
    const outB64 =
      parsed.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes[0]!.value
        .bytesValue!;
    const decodedOut = Buffer.from(outB64, "base64").toString("utf8");
    expect(decodedOut).not.toContain(b64Secret);
    expect(decodedOut).not.toContain("/Users/alice");
    expect(decodedOut).toContain("~/app");

    const protoBytesIn = encodeExportLogsRequest({
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  attributes: [
                    {
                      key: "payload_bytes",
                      value: {
                        bytesValue: Buffer.from(
                          `token=${b64Secret} at /Users/bob/app`,
                          "utf8",
                        ),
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
    const protoBytesOut = scrubOtlpLogsProtobuf(protoBytesIn, {
      hostId: "h-proto-b64",
      promptExport: false,
    });
    expect(protoBytesOut.body.toString("utf8")).not.toContain(b64Secret);
    expect(protoBytesOut.body.toString("utf8")).not.toContain("/Users/bob");
  });

  test("scrubs JSON and Protobuf OTLP metrics resource, scope, and data-point attributes", () => {
    const secret = `${"sk-"}m2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const jsonIn = Buffer.from(
      JSON.stringify({
        resourceMetrics: [
          {
            resource: {
              attributes: [
                { key: "api_key", value: { stringValue: secret } },
                { key: "cwd", value: { stringValue: "/Users/alice/repo" } },
              ],
            },
            scopeMetrics: [
              {
                scope: {
                  name: "meter",
                  attributes: [
                    { key: "token", value: { stringValue: secret } },
                  ],
                },
                metrics: [
                  {
                    name: "agent.tokens",
                    sum: {
                      dataPoints: [
                        {
                          asInt: "42",
                          attributes: [
                            {
                              key: "user.email",
                              value: { stringValue: "alice@corp.com" },
                            },
                            {
                              key: "path",
                              value: {
                                stringValue: `/Users/alice/app ${secret}`,
                              },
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
    const jsonOut = scrubOtlpMetricsJson(jsonIn, {
      hostId: "h-m1",
      promptExport: false,
    });
    const jsonText = jsonOut.body.toString("utf8");
    expect(jsonText).not.toContain(secret);
    expect(jsonText).not.toContain("alice@corp.com");
    expect(jsonText).not.toContain("/Users/alice");
    expect(jsonText).toContain("~/repo");

    const protoIn = encodeExportMetricsRequest({
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "api_key", value: { stringValue: secret } },
              { key: "cwd", value: { stringValue: "/Users/bob/proj" } },
            ],
            unknown: [],
          },
          scopeMetrics: [
            {
              scope: {
                attributes: [{ key: "secret", value: { stringValue: secret } }],
                unknown: [],
              },
              metrics: [
                {
                  name: "agent.tokens",
                  metadata: [],
                  data: {
                    fieldNumber: 7,
                    dataPoints: [
                      {
                        attrField: 7,
                        exemplarField: 5,
                        attributes: [
                          {
                            key: "user.email",
                            value: { stringValue: "bob@corp.com" },
                          },
                          {
                            key: "label",
                            value: { stringValue: `/Users/bob/app ${secret}` },
                          },
                        ],
                        exemplars: [],
                        unknown: [],
                      },
                    ],
                    unknown: [],
                  },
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
    const protoOut = scrubOtlpMetricsProtobuf(protoIn, {
      hostId: "h-m2",
      promptExport: false,
    });
    expect(protoOut.body.toString("utf8")).not.toContain(secret);
    expect(protoOut.body.toString("utf8")).not.toContain("bob@corp.com");
    expect(protoOut.body.toString("utf8")).not.toContain("/Users/bob");
    const decoded = decodeExportMetricsRequest(protoOut.body);
    expect(
      decoded.resourceMetrics[0]!.scopeMetrics[0]!.metrics[0]!.data!.dataPoints[0]!.attributes.some(
        (kv) => kv.key === "user.email",
      ),
    ).toBe(false);
  });

  test("scrubs instrumentation scope.attributes on logs and traces in JSON and Protobuf", () => {
    const scopeSecret = `${"sk-"}c2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const jsonLogOut = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  scope: {
                    name: "my.scope",
                    attributes: [
                      { key: "password", value: { stringValue: scopeSecret } },
                      {
                        key: "note",
                        value: { stringValue: `/Users/alice/x ${scopeSecret}` },
                      },
                    ],
                  },
                  logRecords: [],
                },
              ],
            },
          ],
        }),
        "utf8",
      ),
      { hostId: "h-s1", promptExport: false },
    );
    expect(jsonLogOut.body.toString("utf8")).not.toContain(scopeSecret);
    expect(jsonLogOut.body.toString("utf8")).not.toContain("/Users/alice");

    const jsonTraceOut = scrubOtlpTracesJson(
      Buffer.from(
        JSON.stringify({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  scope: {
                    name: "my.scope",
                    attributes: [
                      { key: "password", value: { stringValue: scopeSecret } },
                    ],
                  },
                  spans: [],
                },
              ],
            },
          ],
        }),
        "utf8",
      ),
      { hostId: "h-s2", promptExport: false },
    );
    expect(jsonTraceOut.body.toString("utf8")).not.toContain(scopeSecret);

    const protoLogIn = encodeExportLogsRequest({
      resourceLogs: [
        {
          scopeLogs: [
            {
              scope: {
                attributes: [
                  { key: "password", value: { stringValue: scopeSecret } },
                  {
                    key: "info",
                    value: { stringValue: `/Users/bob/y ${scopeSecret}` },
                  },
                ],
                unknown: [],
              },
              logRecords: [],
              unknown: [],
            },
          ],
          unknown: [],
        },
      ],
      unknown: [],
    });
    const protoLogOut = scrubOtlpLogsProtobuf(protoLogIn, {
      hostId: "h-s3",
      promptExport: false,
    });
    expect(protoLogOut.body.toString("utf8")).not.toContain(scopeSecret);
    expect(protoLogOut.body.toString("utf8")).not.toContain("/Users/bob");

    const protoTraceIn = encodeExportTracesRequest({
      resourceSpans: [
        {
          scopeSpans: [
            {
              scope: {
                attributes: [
                  { key: "password", value: { stringValue: scopeSecret } },
                ],
                unknown: [],
              },
              spans: [],
              unknown: [],
            },
          ],
          unknown: [],
        },
      ],
      unknown: [],
    });
    const protoTraceOut = scrubOtlpTracesProtobuf(protoTraceIn, {
      hostId: "h-s4",
      promptExport: false,
    });
    expect(protoTraceOut.body.toString("utf8")).not.toContain(scopeSecret);
  });

  test("strips GenAI prompt/message attributes when promptExport is false while preserving metadata", () => {
    const privateMsg = "PRIVATE_INTERNAL_DESIGN_DOC_TEXT_99";
    const jsonIn = Buffer.from(
      JSON.stringify({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "gen_ai.input.messages",
                        value: { stringValue: privateMsg },
                      },
                      {
                        key: "gen_ai.prompt",
                        value: { stringValue: privateMsg },
                      },
                      {
                        key: "gen_ai.prompt.0.content",
                        value: { stringValue: privateMsg },
                      },
                      {
                        key: "gen_ai.completion.0.content",
                        value: { stringValue: privateMsg },
                      },
                      {
                        key: "prompt_id",
                        value: { stringValue: "pid-keep-1" },
                      },
                      {
                        key: "gen_ai.usage.input_tokens",
                        value: { intValue: "250" },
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
    const jsonOut = scrubOtlpLogsJson(jsonIn, {
      hostId: "h-g1",
      promptExport: false,
    });
    const jText = jsonOut.body.toString("utf8");
    expect(jText).not.toContain(privateMsg);
    expect(jText).toContain("pid-keep-1");
    expect(jText).toContain("250");

    const protoIn = encodeExportLogsRequest({
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  attributes: [
                    {
                      key: "gen_ai.input.messages",
                      value: { stringValue: privateMsg },
                    },
                    {
                      key: "gen_ai.prompt.0.content",
                      value: { stringValue: privateMsg },
                    },
                    {
                      key: "prompt_id",
                      value: { stringValue: "pid-keep-2" },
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
    const protoOut = scrubOtlpLogsProtobuf(protoIn, {
      hostId: "h-g2",
      promptExport: false,
    });
    expect(protoOut.body.toString("utf8")).not.toContain(privateMsg);
    expect(protoOut.body.toString("utf8")).toContain("pid-keep-2");
  });

  test("scrubs span link attributes in JSON and Protobuf and redacts secrets inside opted-in prompts", () => {
    const linkSecret = `${"ghp_"}l2Qr7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2W9k`;
    const jsonTrace = scrubOtlpTracesJson(
      Buffer.from(
        JSON.stringify({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    {
                      name: "linked-op",
                      attributes: [],
                      links: [
                        {
                          traceId: "0123456789abcdef0123456789abcdef",
                          spanId: "0123456789abcdef",
                          attributes: [
                            {
                              key: "authorization",
                              value: { stringValue: `Bearer ${linkSecret}` },
                            },
                            {
                              key: "prompt",
                              value: { stringValue: "PRIVATE_LINK_PROMPT" },
                            },
                            {
                              key: "note",
                              value: {
                                stringValue: `/Users/alice/app ${linkSecret}`,
                              },
                            },
                          ],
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
      { hostId: "h-lnk1", promptExport: false },
    );
    const jtText = jsonTrace.body.toString("utf8");
    expect(jtText).not.toContain(linkSecret);
    expect(jtText).not.toContain("PRIVATE_LINK_PROMPT");
    expect(jtText).toContain("0123456789abcdef0123456789abcdef");

    const protoTraceIn = encodeExportTracesRequest({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  name: "linked-op",
                  attributes: [],
                  links: [
                    {
                      attributes: [
                        {
                          key: "authorization",
                          value: { stringValue: `Bearer ${linkSecret}` },
                        },
                        {
                          key: "prompt",
                          value: { stringValue: "PRIVATE_LINK_PROMPT" },
                        },
                      ],
                      unknown: [
                        {
                          fieldNumber: 1,
                          wireType: 2,
                          raw: Buffer.concat([
                            Buffer.from([16]),
                            Buffer.from("0123456789abcdef", "utf8"),
                          ]),
                        },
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
        },
      ],
      unknown: [],
    });
    const protoTraceOut = scrubOtlpTracesProtobuf(protoTraceIn, {
      hostId: "h-lnk2",
      promptExport: false,
    });
    expect(protoTraceOut.body.toString("utf8")).not.toContain(linkSecret);
    expect(protoTraceOut.body.toString("utf8")).not.toContain(
      "PRIVATE_LINK_PROMPT",
    );
    const decoded = decodeExportTracesRequest(protoTraceOut.body);
    expect(
      decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.links![0]!.unknown
        .length,
    ).toBe(1);

    // Opted-in promptExport: true retains normal text while redacting pasted secrets
    const promptSecret = `${"sk-"}r2Qr7vN4bL8zW1cFhJ3t${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`;
    const optedIn = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "codex.user_prompt" },
                        },
                        {
                          key: "prompt",
                          value: {
                            stringValue: `Please debug key ${promptSecret} in /Users/alice/app`,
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
      { hostId: "h-opt1", promptExport: true },
    );
    const optedText = optedIn.body.toString("utf8");
    expect(optedText).toContain("Please debug key");
    expect(optedText).toContain("~/app");
    expect(optedText).not.toContain(promptSecret);
    expect(optedText).not.toContain("/Users/alice");
  });

  test("strips raw tool_result log bodies without secret patterns and matches IPv6 NO_PROXY entries", () => {
    const privateCode =
      "export const proprietaryPricingFormula = (x) => x * 42;";
    const jsonRes = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: { stringValue: privateCode },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "tool_result" },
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
      { hostId: "h-tr1", promptExport: false },
    );
    expect(jsonRes.body.toString("utf8")).not.toContain(
      "proprietaryPricingFormula",
    );

    const protoRes = scrubOtlpLogsProtobuf(
      encodeExportLogsRequest({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  {
                    body: { stringValue: privateCode },
                    eventName: "claude_code.tool_result",
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "claude_code.tool_result" },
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
      { hostId: "h-tr2", promptExport: false },
    );
    expect(protoRes.body.toString("utf8")).not.toContain(
      "proprietaryPricingFormula",
    );

    expect(matchesNoProxy("[::1]", "::1")).toBe(true);
    expect(matchesNoProxy("[::1]", "[::1]:4320")).toBe(true);
    expect(matchesNoProxy("::1", "::1")).toBe(true);
    expect(matchesNoProxy("127.0.0.1", "localhost,::1,127.0.0.1")).toBe(true);
    expect(matchesNoProxy("telemetry.corp", "::1")).toBe(false);
  });

  test("strips api_response_body, api_request_body, assistant_response bodies and raw text attributes", () => {
    const privateDoc = "CONFIDENTIAL_BOARD_DECK_REVENUE_PROJECTION_Q4";
    const jsonOut = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      body: { stringValue: privateDoc },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "api_response_body" },
                        },
                        { key: "text", value: { stringValue: privateDoc } },
                      ],
                    },
                    {
                      body: { stringValue: privateDoc },
                      attributes: [
                        {
                          key: "event.name",
                          value: { stringValue: "assistant_response" },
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
      { hostId: "h-body1", promptExport: false },
    );
    expect(jsonOut.body.toString("utf8")).not.toContain(privateDoc);

    const protoOut = scrubOtlpLogsProtobuf(
      encodeExportLogsRequest({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  {
                    body: { stringValue: privateDoc },
                    eventName: "api_request_body",
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "api_request_body" },
                      },
                      { key: "text", value: { stringValue: privateDoc } },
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
      { hostId: "h-body2", promptExport: false },
    );
    expect(protoOut.body.toString("utf8")).not.toContain(privateDoc);
  });

  test("strips opaque credential keys (token, client_secret, apiKey, nested) in JSON and Protobuf while keeping token metrics", () => {
    const opaque1 = "opaque-cred-alpha-99887766";
    const opaque2 = "opaque-cred-bravo-55443322";
    const opaque3 = "opaque-cred-charlie-11223344";
    const opaqueNested = "opaque-cred-nested-77665544";
    const jsonOut = scrubOtlpLogsJson(
      Buffer.from(
        JSON.stringify({
          resourceLogs: [
            {
              scopeLogs: [
                {
                  logRecords: [
                    {
                      attributes: [
                        { key: "token", value: { stringValue: opaque1 } },
                        {
                          key: "client_secret",
                          value: { stringValue: opaque2 },
                        },
                        { key: "apiKey", value: { stringValue: opaque3 } },
                        {
                          key: "nested_meta",
                          value: {
                            kvlistValue: {
                              values: [
                                {
                                  key: "authToken",
                                  value: { stringValue: opaqueNested },
                                },
                                {
                                  key: "safe_tag",
                                  value: { stringValue: "keep-me" },
                                },
                              ],
                            },
                          },
                        },
                        { key: "input_tokens", value: { intValue: "420" } },
                        {
                          key: "input_token_count",
                          value: { intValue: "420" },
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
      { hostId: "h-cred1", promptExport: false },
    );
    const jsonText = jsonOut.body.toString("utf8");
    expect(jsonText).not.toContain(opaque1);
    expect(jsonText).not.toContain(opaque2);
    expect(jsonText).not.toContain(opaque3);
    expect(jsonText).not.toContain(opaqueNested);
    expect(jsonText).toContain("keep-me");
    expect(jsonText).toContain("input_tokens");
    expect(jsonText).toContain("input_token_count");

    const protoOut = scrubOtlpLogsProtobuf(
      encodeExportLogsRequest({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      { key: "token", value: { stringValue: opaque1 } },
                      {
                        key: "client_secret",
                        value: { stringValue: opaque2 },
                      },
                      { key: "apiKey", value: { stringValue: opaque3 } },
                      {
                        key: "http.request.header.x-api-key",
                        value: { stringValue: opaqueNested },
                      },
                      { key: "input_tokens", value: { intValue: "420" } },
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
      { hostId: "h-cred2", promptExport: false },
    );
    const protoText = protoOut.body.toString("utf8");
    expect(protoText).not.toContain(opaque1);
    expect(protoText).not.toContain(opaque2);
    expect(protoText).not.toContain(opaque3);
    expect(protoText).not.toContain(opaqueNested);
    expect(protoText).toContain("input_tokens");
  });
});
