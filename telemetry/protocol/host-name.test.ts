import { describe, expect, test } from "bun:test";
import { applyNormalizedHostAttr, normalizeHostName } from "./host-name";
import { decodeExportLogsRequest, encodeExportLogsRequest } from "./otlp-proto";
import { scrubOtlpLogsJson, scrubOtlpLogsProtobuf } from "./otlp-scrub";

describe("host.name .local normalization", () => {
  test("strips trailing .local suffix while preserving other host names", () => {
    expect(normalizeHostName("Adams-MacBook-Pro.local")).toBe(
      "Adams-MacBook-Pro",
    );
    expect(normalizeHostName("Adams-MacBook-Pro.LOCAL")).toBe(
      "Adams-MacBook-Pro",
    );
    expect(normalizeHostName("CDHVC2HW3L")).toBe("CDHVC2HW3L");
    expect(normalizeHostName("omarchy")).toBe("omarchy");
    expect(normalizeHostName("host.corp.example")).toBe("host.corp.example");
  });

  test("normalizes existing .local host.name and injects fallback when absent", () => {
    const withLocal = [
      { key: "host.name", value: { stringValue: "Adams-MacBook-Pro.local" } },
    ];
    applyNormalizedHostAttr(withLocal, "Adams-MacBook-Pro");
    expect(withLocal).toEqual([
      { key: "host.name", value: { stringValue: "Adams-MacBook-Pro" } },
    ]);

    const empty: Array<{ key: string; value: { stringValue: string } }> = [];
    applyNormalizedHostAttr(empty, "Adams-MacBook-Pro.local");
    expect(empty).toEqual([
      { key: "host.name", value: { stringValue: "Adams-MacBook-Pro" } },
    ]);
  });

  test("scrubOtlpLogsProtobuf and scrubOtlpLogsJson normalize Codex .local host.name", () => {
    const rawProto = encodeExportLogsRequest({
      resourceLogs: [
        {
          resource: {
            attributes: [
              {
                key: "service.name",
                value: { stringValue: "codex-app-server" },
              },
              {
                key: "host.name",
                value: { stringValue: "Adams-MacBook-Pro.local" },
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
    const scrubbedProto = scrubOtlpLogsProtobuf(rawProto, {
      hostId: "Adams-MacBook-Pro",
      promptExport: false,
    });
    const decoded = decodeExportLogsRequest(scrubbedProto.body);
    const protoHost = decoded.resourceLogs[0]?.resource?.attributes.find(
      (a) => a.key === "host.name",
    )?.value?.stringValue;
    expect(protoHost).toBe("Adams-MacBook-Pro");

    const rawJson = Buffer.from(
      JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                {
                  key: "service.name",
                  value: { stringValue: "codex-app-server" },
                },
                {
                  key: "host.name",
                  value: { stringValue: "Adams-MacBook-Pro.local" },
                },
              ],
            },
            scopeLogs: [],
          },
        ],
      }),
      "utf8",
    );
    const scrubbedJson = scrubOtlpLogsJson(rawJson, {
      hostId: "Adams-MacBook-Pro",
      promptExport: false,
    });
    const parsed = JSON.parse(scrubbedJson.body.toString("utf8")) as {
      resourceLogs: Array<{
        resource: {
          attributes: Array<{ key: string; value: { stringValue?: string } }>;
        };
      }>;
    };
    const jsonHost = parsed.resourceLogs[0]?.resource.attributes.find(
      (a) => a.key === "host.name",
    )?.value.stringValue;
    expect(jsonHost).toBe("Adams-MacBook-Pro");
  });
});
