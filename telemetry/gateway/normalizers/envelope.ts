/**
 * Shared envelope, coercion, and safety-event helpers for gateway normalizers.
 */

import {
  CANONICAL_SCHEMA,
  type NormalizerContext,
  type SafetyEvent,
} from "../../protocol/canonical";
import { classifyExposureTier } from "../../protocol/command-shape";

export interface OtlpLogInput {
  harness: string;
  ts: string;
  eventName: string;
  attrs: Record<string, string | number | boolean>;
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;

export function num(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (NUMERIC_STRING_RE.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

export function strArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === "string");
  }
  if (typeof value === "string" && value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      return [];
    }
  }
  return [];
}

export function baseEnvelope(params: {
  harness: string;
  ts: string;
  sessionId: string;
  rootSessionId?: string;
  turnId?: string;
  workdir?: string;
  ctx: NormalizerContext;
}) {
  return {
    schema: CANONICAL_SCHEMA,
    ts: params.ts,
    harness: params.harness,
    harness_version: params.ctx.harnessVersion,
    host_id: params.ctx.hostId,
    session_id: params.sessionId,
    root_session_id: params.rootSessionId || params.sessionId,
    turn_id: params.turnId ?? "",
    workdir: params.workdir ?? "",
    source_mode: params.ctx.sourceMode,
  };
}

export function buildSafetyEvents(params: {
  base: ReturnType<typeof baseEnvelope>;
  callId: string;
  kinds: string[];
  surface: string;
  snippet: string;
  targets: string[];
  commandHead: string;
  commandSub?: string;
  segmentCount?: number;
}): SafetyEvent[] {
  const tier = classifyExposureTier({
    targets: params.targets,
    snippet: params.snippet,
    commandHead: params.commandHead,
    ...(params.commandSub !== undefined
      ? { commandSub: params.commandSub }
      : {}),
    ...(params.segmentCount !== undefined
      ? { segmentCount: params.segmentCount }
      : {}),
  });
  const validSurface = (
    [
      "prompt",
      "tool_arguments",
      "tool_output",
      "tool_call",
      "error_output",
      "otel_attr",
    ] as const
  ).includes(params.surface as SafetyEvent["surface"])
    ? (params.surface as SafetyEvent["surface"])
    : "tool_arguments";

  return params.kinds.map((kind) => ({
    ...params.base,
    event_type: "safety_event",
    call_id: params.callId,
    event_family: kind === "email" ? "pii_exposure" : "secret_exposure",
    kind,
    surface: validSurface,
    exposure_tier: tier,
    snippet: params.snippet,
    targets: params.targets,
  }));
}
