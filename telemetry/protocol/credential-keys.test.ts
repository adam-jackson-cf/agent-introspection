import { describe, expect, test } from "bun:test";
import { isCredentialAttrExposure, isCredentialKey } from "./credential-keys";
import { scrubOtlpLogsJson, scrubOtlpLogsProtobuf } from "./otlp-scrub";
import { encodeExportLogsRequest } from "./otlp-proto";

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
    const canary = ["sk", "proj", "RealSecretValue1234567890"].join("-");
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
});
