/**
 * Host hook capture for Oh-My-Pi (`omp`).
 *
 * Supports BOTH CLI invocation (`relay.mjs hook omp <event>`) AND direct ESM
 * import inside OMP's `activity.ts` extension (avoiding subprocess forks!).
 */

import type { RelayConfig } from "../../protocol/config";
import { loadRelayConfig } from "../../protocol/config";
import { redactCoreSecrets, redactHomePaths } from "../../protocol/redact";
import { writeSpoolItem, spawnBackgroundFlush } from "../spool";
import {
  deriveToolCallAttrs,
  deriveToolFailureAttrs,
  makeHookRecord,
  shortToken,
  validateSessionId,
  type HookRecord,
} from "./claude";

function textOf(envelope: Record<string, unknown>, key: string): string {
  const val = envelope[key];
  return typeof val === "string" ? val : "";
}

function normalizeOmpRetry(
  event: string,
  envelope: Record<string, unknown>,
): { eventType: string; key: string; attrs: Record<string, unknown> } {
  const phase = event.slice("auto_retry_".length);
  const rawAttempt = envelope["attempt"];
  const attempt =
    typeof rawAttempt === "number" && Number.isFinite(rawAttempt)
      ? rawAttempt
      : 0;
  const attrs: Record<string, unknown> = { attempt, phase };
  if (phase === "end") attrs["success"] = envelope["success"] === true ? 1 : 0;
  return { eventType: "retry", key: `${phase}:${attempt}`, attrs };
}

function normalizeOmpSimple(
  event: string,
  envelope: Record<string, unknown>,
): { eventType: string; key: string; attrs: Record<string, unknown> } | null {
  if (event === "tool_call") {
    return {
      eventType: "tool_call",
      key: textOf(envelope, "tool_use_id"),
      attrs: deriveToolCallAttrs(envelope),
    };
  }
  if (event === "tool_result") {
    return {
      eventType: "tool_failure",
      key: textOf(envelope, "tool_use_id"),
      attrs: deriveToolFailureAttrs(envelope),
    };
  }
  if (event === "tool_approval_resolved") {
    const toolUseId = textOf(envelope, "tool_use_id");
    return {
      eventType: "approval",
      key: toolUseId,
      attrs: {
        tool_use_id: toolUseId,
        tool_name: textOf(envelope, "tool_name"),
        approved: envelope["approved"] === true ? 1 : 0,
      },
    };
  }
  if (event === "auto_retry_start" || event === "auto_retry_end") {
    return normalizeOmpRetry(event, envelope);
  }
  if (event === "session_compact") {
    const trigger = shortToken(envelope["trigger"], "unknown");
    return { eventType: "compaction", key: trigger, attrs: { trigger } };
  }
  return null;
}

export function normalizeOmpHook(
  event: string,
  envelope: Record<string, unknown>,
  nowMs = Date.now(),
): HookRecord[] {
  const sessionId = validateSessionId(envelope);
  const occurredAt = new Date(nowMs).toISOString();

  if (event === "input") {
    if (envelope["idle"] === false) {
      return [
        makeHookRecord({
          producer: "omp",
          sessionId,
          eventType: "steer",
          occurredAt,
          key: "",
          attrs: { prompt_length: textOf(envelope, "text").length },
        }),
      ];
    }
    return [];
  }

  const simple = normalizeOmpSimple(event, envelope);
  if (!simple) {
    throw new Error(`unsupported omp hook: ${event}`);
  }
  return [
    makeHookRecord({
      producer: "omp",
      sessionId,
      eventType: simple.eventType,
      occurredAt,
      key: simple.key,
      attrs: simple.attrs,
    }),
  ];
}

export function buildOmpPromptOtlp(params: {
  sessionId: string;
  prompt: string;
  hostId: string;
  serviceName?: string;
  promptExport: boolean;
  cwd?: string;
  nowMs?: number;
}): Record<string, unknown> {
  const nowNano = `${BigInt(Math.trunc(params.nowMs ?? Date.now())) * 1_000_000n}`;
  const attrs: Array<Record<string, unknown>> = [
    { key: "event.name", value: { stringValue: "omp.user_prompt" } },
    { key: "session.id", value: { stringValue: params.sessionId } },
    { key: "prompt_length", value: { intValue: String(params.prompt.length) } },
  ];
  if (params.cwd) {
    attrs.push({
      key: "cwd",
      value: { stringValue: redactHomePaths(params.cwd) },
    });
  }
  if (params.promptExport && params.prompt) {
    const safePrompt = redactHomePaths(redactCoreSecrets(params.prompt, true));
    attrs.push({ key: "prompt", value: { stringValue: safePrompt } });
  }
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            {
              key: "service.name",
              value: { stringValue: params.serviceName ?? "oh-my-pi" },
            },
            { key: "host.name", value: { stringValue: params.hostId } },
          ],
        },
        scopeLogs: [
          {
            scope: { name: "agent-introspection.activity" },
            logRecords: [
              {
                timeUnixNano: nowNano,
                observedTimeUnixNano: nowNano,
                severityText: "INFO",
                body: { stringValue: "omp.user_prompt" },
                attributes: attrs,
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Direct in-process ESM helper for OMP's `activity.ts` extension.
 * Writes atomically to the shared relay spool without spawning a hook subprocess.
 */
export function emitOmpEventDirect(
  event: string,
  envelope: Record<string, unknown>,
  options: {
    config?: RelayConfig;
    relayScriptPath?: string;
    triggerFlush?: boolean;
  } = {},
): number {
  try {
    const config = options.config ?? loadRelayConfig();
    const records = normalizeOmpHook(event, envelope);
    for (const rec of records) {
      writeSpoolItem(config, "hook_event", rec);
    }
    if (
      records.length > 0 &&
      options.triggerFlush !== false &&
      options.relayScriptPath
    ) {
      spawnBackgroundFlush(options.relayScriptPath, config.configPath);
    }
    return records.length;
  } catch {
    return 0;
  }
}

function isOmpPromptExportEnabled(
  config: RelayConfig,
  override?: boolean,
): boolean {
  if (override !== undefined) return override;
  return (
    config.promptExport ||
    process.env["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] === "1"
  );
}

function maybeTriggerFlush(
  config: RelayConfig,
  options: { relayScriptPath?: string; triggerFlush?: boolean },
): void {
  if (options.triggerFlush !== false && options.relayScriptPath) {
    spawnBackgroundFlush(options.relayScriptPath, config.configPath);
  }
}

export function emitOmpPromptDirect(
  sessionId: string,
  prompt: string,
  options: {
    config?: RelayConfig;
    relayScriptPath?: string;
    promptExport?: boolean;
    serviceName?: string;
    cwd?: string;
    triggerFlush?: boolean;
  } = {},
): boolean {
  try {
    if (!sessionId || !prompt) return false;
    const config = options.config ?? loadRelayConfig();
    if (!isOmpPromptExportEnabled(config, options.promptExport)) return false;
    const serviceName =
      options.serviceName ?? process.env["OTEL_SERVICE_NAME"] ?? "oh-my-pi";
    const otlpBody = buildOmpPromptOtlp({
      sessionId,
      prompt,
      hostId: config.hostId,
      serviceName,
      promptExport: true,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    writeSpoolItem(config, "omp_prompt", { otlpBody });
    maybeTriggerFlush(config, options);
    return true;
  } catch {
    return false;
  }
}
