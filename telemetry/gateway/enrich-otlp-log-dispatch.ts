import type { CanonicalEvent, NormalizerContext } from "../protocol/canonical";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";
import type { ProtoLogRecord } from "../protocol/otlp-proto";
import {
  canonicalServiceName,
  flattenProtoAttrs,
  getProtoAttr,
  nanosToIso,
  parseJsonStringArray,
  upsertProtoAttr,
} from "./enrich-common";
import {
  correlateClaudeApiLog,
  correlateCodexLlmDurations,
  correlateNativeToolResults,
  enrichCallEventFromHook,
} from "./enrich-correlation";
import { enrichHookRecord } from "./enrich-hooks";
import {
  codexOtlpNormalizer,
  normalizeClaudeApiLog,
  normalizeClaudeToolDecisionLog,
  normalizeClaudeToolResultLog,
  normalizeNativeUserPromptLog,
} from "./normalizers";

function enrichCodexToolResultAttrs(lr: ProtoLogRecord): void {
  const preview = getProtoAttr(lr.attributes, "x.command_preview");
  const hasPrecomputed = Boolean(getProtoAttr(lr.attributes, "x.command_head"));
  if (preview && !hasPrecomputed) {
    const shape = commandShape(preview);
    upsertProtoAttr(lr.attributes, "x.command_head", {
      stringValue: shape.head,
    });
    upsertProtoAttr(lr.attributes, "x.command_sub", { stringValue: shape.sub });
    upsertProtoAttr(lr.attributes, "x.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
    upsertProtoAttr(lr.attributes, "x.gate_bypass", {
      stringValue: String(detectGateBypass(preview, shape.head)),
    });
    upsertProtoAttr(lr.attributes, "x.gate_run", {
      doubleValue: shape.gate_run,
    });
    upsertProtoAttr(lr.attributes, "x.segments", {
      doubleValue: shape.segments,
    });
  }
  if (getProtoAttr(lr.attributes, "x.exposure_kinds")) {
    const rawSeg = Number(getProtoAttr(lr.attributes, "x.segments"));
    const tier = classifyExposureTier({
      targets: parseJsonStringArray(getProtoAttr(lr.attributes, "x.targets")),
      snippet: getProtoAttr(lr.attributes, "x.exposure_snippet"),
      commandHead: getProtoAttr(lr.attributes, "x.command_head"),
      commandSub: getProtoAttr(lr.attributes, "x.command_sub"),
      ...(Number.isFinite(rawSeg) && rawSeg > 0
        ? { segmentCount: rawSeg }
        : {}),
    });
    upsertProtoAttr(lr.attributes, "x.exposure_tier", { stringValue: tier });
  }
  lr.attributes = lr.attributes.filter((kv) => kv.key !== "x.command_preview");
}

function protoLogTimestamp(lr: ProtoLogRecord): string {
  let observed: bigint | undefined;
  for (const f of lr.unknown) {
    if (f.wireType !== 1 || f.raw.length !== 8) continue;
    if (f.fieldNumber === 1) {
      const ns = f.raw.readBigUInt64LE(0);
      if (ns > 0n) return nanosToIso(ns);
    } else if (f.fieldNumber === 11 && observed === undefined) {
      const ns = f.raw.readBigUInt64LE(0);
      if (ns > 0n) observed = ns;
    }
  }
  return nanosToIso(observed);
}

export function jsonLogTimestamp(lr: Record<string, unknown>): string {
  const raw = lr["timeUnixNano"] ?? lr["observedTimeUnixNano"];
  if (typeof raw === "string" || typeof raw === "number") {
    return nanosToIso(raw);
  }
  return new Date().toISOString();
}

const CLAUDE_API_EVENTS = new Set([
  "api_request",
  "api_error",
  "api_retries_exhausted",
  "claude_code.api_request",
  "claude_code.api_error",
  "claude_code.api_retries_exhausted",
]);

function isClaudeApiEvent(eventName: string, canonicalSvc: string): boolean {
  if (eventName.startsWith("claude_code.api_")) {
    return CLAUDE_API_EVENTS.has(eventName);
  }
  return (
    CLAUDE_API_EVENTS.has(eventName) &&
    canonicalSvc.toLowerCase().includes("claude")
  );
}

function enrichHookOtlpBody(
  lr: ProtoLogRecord,
  hostId: string,
  promptExport: boolean,
): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  const raw = lr.body?.stringValue;
  if (typeof raw !== "string") return { canonical: [], driftWarnings: [] };
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const { enriched, canonical, driftWarnings } = enrichHookRecord(
    parsed,
    hostId,
    promptExport,
  );
  lr.body = { stringValue: JSON.stringify(enriched) };
  return { canonical, driftWarnings };
}

function isClaudeToolResultEvent(
  eventName: string,
  canonicalSvc: string,
): boolean {
  return (
    eventName === "claude_code.tool_result" ||
    (canonicalSvc === "claude-code" && eventName === "tool_result")
  );
}

function isClaudeToolDecisionEvent(
  eventName: string,
  canonicalSvc: string,
): boolean {
  return (
    eventName === "claude_code.tool_decision" ||
    (canonicalSvc === "claude-code" && eventName === "tool_decision")
  );
}

function dispatchNativeLog(
  input: {
    harness: string;
    ts: string;
    eventName: string;
    attrs: Record<string, string | number | boolean>;
  },
  ctx: NormalizerContext,
): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  if (input.harness.startsWith("codex")) {
    const res = codexOtlpNormalizer.normalize(input, ctx);
    return {
      canonical: correlateCodexLlmDurations(res.events),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeApiEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeApiLog(input, ctx);
    return {
      canonical: correlateClaudeApiLog(res.events, input.attrs),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeToolResultEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeToolResultLog(input, ctx);
    return {
      canonical: correlateNativeToolResults(res.events),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeToolDecisionEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeToolDecisionLog(input, ctx);
    return {
      canonical: res.events.map(enrichCallEventFromHook),
      driftWarnings: res.driftWarnings,
    };
  }
  const promptRes = normalizeNativeUserPromptLog(input, ctx);
  return {
    canonical: promptRes.events,
    driftWarnings: promptRes.driftWarnings,
  };
}

export function enrichCodexProtoLog(params: {
  lr: ProtoLogRecord;
  serviceName: string;
  hostId: string;
  promptExport: boolean;
  eventTs?: string;
}): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  const { lr, hostId, promptExport, eventTs } = params;
  const canonicalSvc = canonicalServiceName(params.serviceName);
  const eventName =
    getProtoAttr(lr.attributes, "event.name") || lr.eventName || "";
  if (eventName === "agent_introspection.hook_event") {
    return enrichHookOtlpBody(lr, hostId, promptExport);
  }
  if (eventName === "codex.tool_result") enrichCodexToolResultAttrs(lr);
  return dispatchNativeLog(
    {
      harness: canonicalSvc,
      ts: eventTs || protoLogTimestamp(lr),
      eventName,
      attrs: flattenProtoAttrs(lr.attributes),
    },
    {
      hostId,
      harnessVersion: "unknown",
      sourceMode: "relay_proxy",
      promptExport,
    },
  );
}
