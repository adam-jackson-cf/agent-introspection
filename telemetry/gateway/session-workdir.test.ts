import { beforeEach, describe, expect, test } from "bun:test";
import {
  CANONICAL_SCHEMA,
  NOT_SUPPORTED,
  type CanonicalEvent,
} from "../protocol/canonical";
import { scrubOtlpLogsJson } from "../protocol/otlp-scrub";
import { buildOmpPromptOtlp } from "../relay/capture/omp";
import { buildCanonicalV1Otlp } from "./enrich";
import {
  fillCanonicalWorkdirs,
  resetSessionWorkdirCache,
} from "./session-workdir";

const base = (
  harness: string,
  sessionId: string,
  workdir: string,
): Pick<
  CanonicalEvent,
  | "schema"
  | "ts"
  | "harness"
  | "harness_version"
  | "host_id"
  | "session_id"
  | "root_session_id"
  | "turn_id"
  | "workdir"
  | "source_mode"
> => ({
  schema: CANONICAL_SCHEMA,
  ts: "2026-12-14T23:00:00.000Z",
  harness,
  harness_version: "1.0.0",
  host_id: "test-host",
  session_id: sessionId,
  root_session_id: sessionId,
  turn_id: "",
  workdir,
  source_mode: "relay_proxy",
});

describe("canonical session workdir propagation and OMP/Codex workdir extraction", () => {
  beforeEach(() => {
    resetSessionWorkdirCache();
  });

  test("propagates workdir across events in the same session without bleeding across sessions", () => {
    const turnWithWd: CanonicalEvent = {
      ...base("codex-app-server", "sess-1", "~/Projects/alpha"),
      event_type: "turn",
      phase: "end",
      duration_ms: 1200,
      errored: false,
      interrupted: false,
      thinking_tokens: NOT_SUPPORTED,
      prompt_id: "",
      prompt_hash: "",
    };
    const llmMissingWd: CanonicalEvent = {
      ...base("codex-app-server", "sess-1", ""),
      event_type: "llm_call",
      model_requested: "gpt-5.4",
      model_served: NOT_SUPPORTED,
      reasoning_effort: "high",
      service_tier: "standard",
      input_tokens: 1000,
      cached_input_tokens: 500,
      cache_creation_tokens: NOT_SUPPORTED,
      cache_ttl_tier: NOT_SUPPORTED,
      output_tokens: 100,
      reasoning_tokens: 20,
      ttft_ms: 200,
      duration_ms: 900,
      attempt: 1,
      outcome: "succeeded",
      error_class: "",
      stream_disconnected: false,
    };
    const otherSessionLlm: CanonicalEvent = {
      ...llmMissingWd,
      session_id: "sess-2",
      root_session_id: "sess-2",
    };

    const filled = fillCanonicalWorkdirs([
      turnWithWd,
      llmMissingWd,
      otherSessionLlm,
    ]);
    expect(filled[1]?.workdir).toBe("~/Projects/alpha");
    expect(filled[2]?.workdir).toBe("");

    // Subsequent batch for sess-1 inherits cached workdir through buildCanonicalV1Otlp
    const otlpBuf = buildCanonicalV1Otlp([llmMissingWd]);
    const parsed = JSON.parse(otlpBuf.toString("utf8")) as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{ body: { stringValue: string } }>;
        }>;
      }>;
    };
    const body = JSON.parse(
      parsed.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.body.stringValue,
    ) as { workdir: string };
    expect(body.workdir).toBe("~/Projects/alpha");
  });

  test("buildOmpPromptOtlp attaches home-redacted cwd for canonical workdir attribution", () => {
    const otlp = buildOmpPromptOtlp({
      sessionId: "omp-sess-1",
      prompt: "Run tests",
      hostId: "test-host",
      promptExport: true,
      cwd: "/Users/alice/Projects/widget",
    }) as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{
            attributes: Array<{ key: string; value: { stringValue?: string } }>;
          }>;
        }>;
      }>;
    };
    const attrs = otlp.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes;
    const cwdAttr = attrs.find((a) => a.key === "cwd");
    expect(cwdAttr?.value.stringValue).toBe("~/Projects/widget");
  });

  test("codex.tool_result scrubber extracts x.workdir from cwd fallback in JSON arguments", () => {
    const payload = Buffer.from(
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
                        value: { stringValue: "codex.tool_result" },
                      },
                      {
                        key: "arguments",
                        value: {
                          stringValue: JSON.stringify({
                            cmd: "git status",
                            cwd: "/Users/alice/Projects/beta",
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
    );
    const res = scrubOtlpLogsJson(payload, {
      hostId: "test-host",
      promptExport: false,
    });
    const out = JSON.parse(res.body.toString("utf8")) as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{
            attributes: Array<{ key: string; value: { stringValue?: string } }>;
          }>;
        }>;
      }>;
    };
    const attrs = out.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes;
    const wd = attrs.find((a) => a.key === "x.workdir");
    expect(wd?.value.stringValue).toBe("~/Projects/beta");
  });
});
