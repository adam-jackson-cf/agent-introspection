import { describe, expect, test } from "bun:test";
import {
  IDENTITY_STRIPPED_KEYS,
  isCredentialAttrExposure,
  isCredentialKey,
  isIdentityStrippedKey,
} from "./credential-keys";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
} from "./otlp-scrub";
import {
  decodeExportTracesRequest,
  encodeExportLogsRequest,
  encodeExportTracesRequest,
} from "./otlp-proto";

describe("credential-keys classification and cred_attr exposure gating", () => {
  test("treats Codex boolean auth feature flags as benign metadata, not credentials", () => {
    const safeFlags = [
      "auth.env_openai_api_key_present",
      "auth.env_codex_api_key_present",
      "auth.env_codex_api_key_enabled",
      "auth.env_refresh_token_url_override_present",
      "auth.header_attached",
    ];
    for (const key of safeFlags) {
      expect(isCredentialKey(key)).toBe(false);
      expect(
        isCredentialAttrExposure({ key, value: { boolValue: true } }),
      ).toBe(false);
    }
  });

  test("rejects non-secret scalar values on credential keys while catching real opaque values", () => {
    expect(isCredentialKey("api_key")).toBe(true);
    expect(isCredentialKey("client_secret")).toBe(true);
    expect(isCredentialKey("token")).toBe(true);

    expect(
      isCredentialAttrExposure({ key: "api_key", value: { boolValue: true } }),
    ).toBe(false);
    expect(
      isCredentialAttrExposure({ key: "token", value: { intValue: "0" } }),
    ).toBe(false);
    expect(
      isCredentialAttrExposure({ key: "password", value: { stringValue: "" } }),
    ).toBe(false);
    expect(
      isCredentialAttrExposure({
        key: "api_key",
        value: { stringValue: "false" },
      }),
    ).toBe(false);
    expect(
      isCredentialAttrExposure({
        key: "token",
        value: { stringValue: "opaque-real-token-9988" },
      }),
    ).toBe(true);
  });

  test("codex.api_request boolean flags emit zero cred_attr exposures in JSON and Protobuf", () => {
    const attrs = [
      { key: "event.name", value: { stringValue: "codex.api_request" } },
      { key: "auth.mode", value: { stringValue: "chatgpt" } },
      {
        key: "auth.env_openai_api_key_present",
        value: { boolValue: false },
      },
      {
        key: "auth.env_codex_api_key_enabled",
        value: { boolValue: false },
      },
      {
        key: "auth.env_refresh_token_url_override_present",
        value: { boolValue: false },
      },
    ];
    const jsonPayload = Buffer.from(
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
            scopeLogs: [{ logRecords: [{ attributes: attrs }] }],
          },
        ],
      }),
    );
    const jsonRes = scrubOtlpLogsJson(jsonPayload, {
      hostId: "test-host",
      promptExport: false,
    });
    expect(jsonRes.stats.exposuresTagged).toBe(0);
    expect(jsonRes.body.toString("utf8")).not.toContain("cred_attr");

    const protoPayload = encodeExportLogsRequest({
      resourceLogs: [
        {
          resource: {
            attributes: [
              {
                key: "service.name",
                value: { stringValue: "codex-app-server" },
              },
            ],
            unknown: [],
          },
          scopeLogs: [
            {
              logRecords: [{ attributes: attrs, unknown: [] }],
              unknown: [],
            },
          ],
          unknown: [],
        },
      ],
      unknown: [],
    });
    const protoRes = scrubOtlpLogsProtobuf(protoPayload, {
      hostId: "test-host",
      promptExport: false,
    });
    expect(protoRes.stats.exposuresTagged).toBe(0);
    expect(protoRes.body.toString("utf8")).not.toContain("cred_attr");
  });

  test("real secret value inside a _present key is still detected and redacted", () => {
    const canary = [
      "sk-",
      "k9Mp2qR7vN4bL8zW1cFh",
      "T3BlbkFJ",
      "m8Np3rS6wV9yB2eG4kJ7",
    ].join("");
    const payload = Buffer.from(
      JSON.stringify({
        resourceLogs: [
          {
            resource: { attributes: [] },
            scopeLogs: [
              {
                logRecords: [
                  {
                    attributes: [
                      {
                        key: "event.name",
                        value: { stringValue: "codex.api_request" },
                      },
                      {
                        key: "auth.env_openai_api_key_present",
                        value: { stringValue: canary },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const res = scrubOtlpLogsJson(payload, {
      hostId: "test-host",
      promptExport: false,
    });
    expect(res.body.toString("utf8")).not.toContain(canary);
  });

  test("Claude Code producer identity span attrs are stripped without false-positive email exposure tags", () => {
    for (const key of IDENTITY_STRIPPED_KEYS) {
      expect(isIdentityStrippedKey(key)).toBe(true);
    }
    const attrs = [
      {
        key: "user.account_uuid",
        value: { stringValue: "11111111-45b5-b2b9-d14ef8060e53" },
      },
      { key: "user.email", value: { stringValue: "dev@example.com" } },
      {
        key: "organization.id",
        value: { stringValue: "062db356-517c-4925-ae96-222222222222" },
      },
      { key: "gen_ai.tool.name", value: { stringValue: "Bash" } },
    ];
    const jsonPayload = Buffer.from(
      JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "claude-code" } },
              ],
            },
            scopeSpans: [
              {
                spans: [{ name: "claude_code.tool", attributes: attrs }],
              },
            ],
          },
        ],
      }),
    );
    const jsonRes = scrubOtlpTracesJson(jsonPayload, {
      hostId: "test-host",
      promptExport: false,
      directEnrich: true,
    });
    expect(jsonRes.stats.exposuresTagged).toBe(0);
    expect(jsonRes.body.toString("utf8")).not.toContain("dev@example.com");
    expect(jsonRes.body.toString("utf8")).not.toContain("x.exposure_kinds");

    const protoPayload = encodeExportTracesRequest({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "claude-code" } },
            ],
            unknown: [],
          },
          scopeSpans: [
            {
              spans: [
                {
                  name: "claude_code.interaction",
                  attributes: attrs,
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
    const protoRes = scrubOtlpTracesProtobuf(protoPayload, {
      hostId: "test-host",
      promptExport: false,
      directEnrich: true,
    });
    expect(protoRes.stats.exposuresTagged).toBe(0);
    expect(protoRes.body.toString("utf8")).not.toContain("dev@example.com");
    const decoded = decodeExportTracesRequest(protoRes.body);
    const spanAttrs =
      decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes;
    expect(spanAttrs.some((kv) => kv.key === "user.email")).toBe(false);
    expect(spanAttrs.some((kv) => kv.key === "x.exposure_kinds")).toBe(false);
  });

  test("email in non-identity span attribute is still tagged and redacted", () => {
    const jsonPayload = Buffer.from(
      JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "claude-code" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    name: "claude_code.tool",
                    attributes: [
                      {
                        key: "error.message",
                        value: { stringValue: "failed for leaked@corp.org" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const res = scrubOtlpTracesJson(jsonPayload, {
      hostId: "test-host",
      promptExport: false,
      directEnrich: true,
    });
    expect(res.stats.exposuresTagged).toBe(1);
    expect(res.body.toString("utf8")).not.toContain("leaked@corp.org");
    expect(res.body.toString("utf8")).toContain("x.exposure_kinds");
    expect(res.body.toString("utf8")).toContain("email");
  });
});
