import { CANONICAL_SCOPE, type CanonicalEvent } from "../protocol/canonical";
import { commandShape, detectGateBypass } from "../protocol/command-shape";
import { sha256Hex } from "../protocol/metadata";
import {
  anyToString as protoAnyToString,
  getAttr as getProtoAttr,
  parseStringArrayJson as parseJsonStringArray,
  upsertAttr as upsertProtoAttr,
  upsertOtlpJsonAttr as upsertJsonAttr,
} from "../protocol/otlp-attrs";
import type { ProtoKeyValue } from "../protocol/otlp-proto";
import { redactCoreSecrets, redactHomePaths } from "../protocol/redact";
import { fillCanonicalWorkdirs } from "./session-workdir";

export {
  getProtoAttr,
  parseJsonStringArray,
  protoAnyToString,
  upsertJsonAttr,
  upsertProtoAttr,
};

export function putBounded<V>(
  map: Map<string, V>,
  key: string,
  val: V,
  maxSize = 2000,
): void {
  map.delete(key);
  map.set(key, val);
  if (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  "Codex Desktop": "codex-app-server",
};

export function canonicalServiceName(serviceName: string): string {
  return SERVICE_ALIASES[serviceName] ?? serviceName;
}

export function isoToNano(iso: string): string {
  const ms = Date.parse(iso);
  const safe = Number.isFinite(ms) ? ms : Date.now();
  return `${BigInt(Math.trunc(safe)) * 1_000_000n}`;
}

export function nanosToIso(
  nanos: bigint | string | number | undefined,
): string {
  try {
    if (nanos === undefined || nanos === null || nanos === "") {
      return new Date().toISOString();
    }
    const big =
      typeof nanos === "bigint"
        ? nanos
        : BigInt(typeof nanos === "number" ? Math.trunc(nanos) : nanos);
    if (big <= 0n) return new Date().toISOString();
    const ms = Number(big / 1_000_000n);
    const d = new Date(ms);
    return Number.isNaN(d.getTime())
      ? new Date().toISOString()
      : d.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

export function attrStr(key: string, value: string): Record<string, unknown> {
  return { key, value: { stringValue: value } };
}

export function extractOtlpScalar(
  val: Record<string, unknown>,
): string | number | boolean | null {
  if (typeof val["stringValue"] === "string") return val["stringValue"];
  if (typeof val["boolValue"] === "boolean") return val["boolValue"];
  if (typeof val["doubleValue"] === "number") return val["doubleValue"];
  if (typeof val["intValue"] === "string") return Number(val["intValue"]);
  if (typeof val["intValue"] === "number") return val["intValue"];
  return null;
}

export function kvListToMap(
  attrs: unknown,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!Array.isArray(attrs)) return out;
  for (const item of attrs) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj["key"] === "string" ? obj["key"] : "";
    const val = obj["value"] as Record<string, unknown> | undefined;
    if (!key || !val) continue;
    const scalar = extractOtlpScalar(val);
    if (scalar !== null) out[key] = scalar;
  }
  return out;
}

export function applyAgyCommandShape(
  rawAttrs: Array<Record<string, unknown>>,
  preview: string,
): void {
  if (!preview) return;
  if (rawAttrs.some((kv) => kv["key"] === "agy.command.head")) return;
  const shape = commandShape(preview);
  if (shape.head) {
    upsertJsonAttr(rawAttrs, "agy.command.head", { stringValue: shape.head });
  }
  if (shape.sub) {
    upsertJsonAttr(rawAttrs, "agy.command.sub", { stringValue: shape.sub });
  }
  upsertJsonAttr(rawAttrs, "agy.command.segments", {
    intValue: String(shape.segments),
  });
  upsertJsonAttr(rawAttrs, "agy.command.gate_bypass", {
    boolValue: detectGateBypass(preview, shape.head) === 1,
  });
  upsertJsonAttr(rawAttrs, "agy.command.gate_run", {
    boolValue: shape.gate_run === 1,
  });
  upsertJsonAttr(rawAttrs, "agy.command.verification_kinds", {
    stringValue: JSON.stringify(shape.verification_kinds),
  });
}

export function flattenProtoAttrs(
  attrs: ProtoKeyValue[],
): Record<string, string | number | boolean> {
  const flat: Record<string, string | number | boolean> = {};
  for (const kv of attrs) {
    if (kv.value?.stringValue !== undefined)
      flat[kv.key] = kv.value.stringValue;
    else if (kv.value?.doubleValue !== undefined)
      flat[kv.key] = kv.value.doubleValue;
    else if (kv.value?.intValue !== undefined)
      flat[kv.key] = Number(kv.value.intValue);
    else if (kv.value?.boolValue !== undefined)
      flat[kv.key] = kv.value.boolValue;
  }
  return flat;
}

const CANONICAL_ID_KEYS = [
  "call_id",
  "tool_name",
  "args_hash",
  "phase",
  "prompt_id",
  "prompt_hash",
  "model_requested",
  "input_tokens",
  "output_tokens",
  "attempt",
  "decision",
  "kind",
  "tier",
  "surface",
  "snippet",
  "snippet_hash",
  "agent_id",
  "outcome",
  "exit_code",
  "trigger",
  "turn_id",
  "root_session_id",
] as const;

export function computeCanonicalEventId(
  ev: CanonicalEvent,
  sourceEventId = "",
): string {
  if (
    ev.event_type === "tool_result" &&
    ev.outcome === "failed" &&
    ev.call_id
  ) {
    const key = [
      ev.schema,
      ev.event_type,
      ev.harness,
      ev.host_id,
      ev.session_id,
      ev.call_id,
      "failed",
    ].join("\0");
    return `canon_${sha256Hex(key).slice(0, 32)}`;
  }
  const rec = ev as unknown as Record<string, unknown>;
  const parts: string[] = [
    ev.schema,
    ev.event_type,
    ev.harness,
    ev.host_id,
    ev.session_id,
    ev.ts,
    ev.source_mode,
    sourceEventId,
  ];
  for (const key of CANONICAL_ID_KEYS) {
    const val = rec[key];
    if (val !== undefined && val !== null && val !== "") {
      parts.push(`${key}=${String(val)}`);
    }
  }
  return `canon_${sha256Hex(parts.join("\0")).slice(0, 32)}`;
}

export function buildCanonicalV1Otlp(events: CanonicalEvent[]): Buffer {
  const logRecords = fillCanonicalWorkdirs(events).map((ev) => {
    const eventId = ev.event_id || computeCanonicalEventId(ev);
    const stamped = ev.event_id ? ev : { ...ev, event_id: eventId };
    return {
      timeUnixNano: isoToNano(stamped.ts),
      severityText: "INFO",
      body: { stringValue: JSON.stringify(stamped) },
      attributes: [
        attrStr("event.name", `canonical.${stamped.event_type}`),
        attrStr("agent_introspection.schema", stamped.schema),
        attrStr("agent_introspection.event_id", eventId),
        attrStr("agent_introspection.event_type", stamped.event_type),
        attrStr("agent_introspection.harness", stamped.harness),
        attrStr("agent_introspection.session_id", stamped.session_id),
        attrStr("agent_introspection.source_mode", stamped.source_mode),
      ],
    };
  });
  const resource = {
    attributes: [attrStr("service.name", "agent-introspection-canonical")],
  };
  const scope = { name: CANONICAL_SCOPE };
  return Buffer.from(
    JSON.stringify({
      resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords }] }],
    }),
    "utf8",
  );
}

export function redactErrorHeader(value: string): string {
  return redactHomePaths(redactCoreSecrets(value, true)).slice(0, 120);
}
