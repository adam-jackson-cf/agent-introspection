import {
  HOOK_EVENT_SCHEMA,
  SPOOL_STATUS_SCHEMA,
  type CanonicalEvent,
} from "../protocol/canonical";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";
import {
  sanitizeHookAttrsMap,
  scrubOtlpTracesJson,
} from "../protocol/otlp-scrub";
import {
  applyAgyCommandShape,
  attrStr,
  computeCanonicalEventId,
  isoToNano,
  kvListToMap,
} from "./enrich-common";
import {
  correlateClaudeTurnHook,
  correlateHookToolFailures,
  rememberToolCallCorrelation,
} from "./enrich-correlation";
import {
  agyNormalizer,
  claudeHookNormalizer,
  ompHookNormalizer,
  type HookEventInput,
} from "./normalizers";

function attachHookExposureTier(rawAttrs: Record<string, unknown>): void {
  if (!Array.isArray(rawAttrs["exposure_kinds"])) return;
  const rawSeg = Number(rawAttrs["segments"]);
  rawAttrs["exposure_tier"] = classifyExposureTier({
    targets: Array.isArray(rawAttrs["targets"])
      ? (rawAttrs["targets"] as string[])
      : [],
    snippet:
      typeof rawAttrs["exposure_snippet"] === "string"
        ? rawAttrs["exposure_snippet"]
        : "",
    commandHead: String(rawAttrs["command_head"] ?? ""),
    commandSub: String(rawAttrs["command_sub"] ?? ""),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
}

function enrichToolCallHookAttrs(rawAttrs: Record<string, unknown>): string {
  const preview =
    typeof rawAttrs["command_preview"] === "string"
      ? rawAttrs["command_preview"]
      : "";
  const hasPrecomputed =
    typeof rawAttrs["command_head"] === "string" &&
    rawAttrs["command_head"].length > 0;
  if (!hasPrecomputed && (preview || !("command_head" in rawAttrs))) {
    const shape = commandShape(preview);
    rawAttrs["command_head"] = shape.head;
    rawAttrs["command_sub"] = shape.sub;
    rawAttrs["segments"] = shape.segments;
    rawAttrs["verification_kinds"] = shape.verification_kinds;
    rawAttrs["gate_run"] = shape.gate_run;
    rawAttrs["gate_bypass"] = detectGateBypass(preview, shape.head);
  }
  attachHookExposureTier(rawAttrs);
  delete rawAttrs["command_preview"];
  return preview;
}

const ALLOWED_HOOK_TOP_KEYS = new Set([
  "schema",
  "event_id",
  "producer",
  "session_id",
  "event_type",
  "occurred_at",
  "attrs",
  "cli_version",
]);

function filterAllowedHookTopKeys(
  record: Record<string, unknown>,
  safeAttrs: Record<string, unknown>,
): Record<string, unknown> {
  const enriched: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (ALLOWED_HOOK_TOP_KEYS.has(k)) enriched[k] = v;
  }
  enriched["attrs"] = safeAttrs;
  return enriched;
}

export function enrichHookRecord(
  record: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): {
  enriched: Record<string, unknown>;
  canonical: CanonicalEvent[];
  driftWarnings: string[];
} {
  const producer = String(record["producer"] ?? "");
  const eventType = String(record["event_type"] ?? "");
  const rawAttrs =
    record["attrs"] && typeof record["attrs"] === "object"
      ? { ...(record["attrs"] as Record<string, unknown>) }
      : {};
  if (eventType === "tool_call") enrichToolCallHookAttrs(rawAttrs);
  const safeAttrs = sanitizeHookAttrsMap(rawAttrs, promptExport, true);
  const enriched = filterAllowedHookTopKeys(record, safeAttrs);
  const input: HookEventInput = {
    producer,
    session_id: String(enriched["session_id"] ?? ""),
    event_type: eventType,
    occurred_at: String(enriched["occurred_at"] ?? new Date().toISOString()),
    attrs: safeAttrs,
  };
  const adapter = producer === "omp" ? ompHookNormalizer : claudeHookNormalizer;
  const res = adapter.normalize(input, {
    hostId,
    harnessVersion: "unknown",
    sourceMode: "relay_hook",
    promptExport,
  });
  const sourceEventId =
    typeof record["event_id"] === "string" ? record["event_id"] : "";
  const stamped = correlateHookToolFailures(
    correlateClaudeTurnHook(
      res.events.map((ev) => ({
        ...ev,
        event_id: computeCanonicalEventId(ev, sourceEventId),
      })),
    ),
  );
  rememberToolCallCorrelation(stamped);
  return { enriched, canonical: stamped, driftWarnings: res.driftWarnings };
}

function scrubSingleAgySpan(
  span: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): void {
  const scrubbed = scrubOtlpTracesJson(
    Buffer.from(
      JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }),
      "utf8",
    ),
    { hostId, promptExport },
  );
  const doc = JSON.parse(scrubbed.body.toString("utf8")) as {
    resourceSpans?: Array<{
      scopeSpans?: Array<{ spans?: Array<Record<string, unknown>> }>;
    }>;
  };
  const out = doc.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.[0];
  if (!out) return;
  span["attributes"] = out["attributes"];
  if (out["name"] !== undefined) span["name"] = out["name"];
  if (out["status"] !== undefined) span["status"] = out["status"];
  if (out["events"] !== undefined) span["events"] = out["events"];
}

export function enrichAgySpanItem(
  span: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): CanonicalEvent[] {
  const rawAttrs = Array.isArray(span["attributes"])
    ? (span["attributes"] as Array<Record<string, unknown>>)
    : [];
  const map = kvListToMap(rawAttrs);
  const preview =
    typeof map["agy.command.preview"] === "string"
      ? map["agy.command.preview"]
      : "";
  applyAgyCommandShape(rawAttrs, preview);
  span["attributes"] = rawAttrs.filter(
    (kv) => kv["key"] !== "agy.command.preview",
  );
  scrubSingleAgySpan(span, hostId, promptExport);
  const enrichedMap = kvListToMap(span["attributes"]);
  const startNs = BigInt(String(span["startTimeUnixNano"] ?? "0") || "0");
  const endNs = BigInt(String(span["endTimeUnixNano"] ?? "0") || "0");
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  const ts =
    startNs > 0n
      ? new Date(Number(startNs / 1_000_000n)).toISOString()
      : new Date().toISOString();
  return agyNormalizer.normalize(
    {
      name: String(span["name"] ?? ""),
      ts,
      durationMs,
      attrs: enrichedMap,
    },
    {
      hostId,
      harnessVersion: "unknown",
      sourceMode: "relay_hook",
      promptExport,
    },
  ).events;
}

export function buildHookOtlpEnvelope(
  hostId: string,
  relayVersion: string,
  records: Array<Record<string, unknown>>,
): Buffer {
  const entries = records.map((rec) => {
    const isStatus = rec["schema"] === SPOOL_STATUS_SCHEMA;
    const eventName = isStatus
      ? "agent_introspection.spool_status"
      : "agent_introspection.hook_event";
    const tsField = isStatus ? "reported_at" : "occurred_at";
    const ts =
      typeof rec[tsField] === "string"
        ? (rec[tsField] as string)
        : new Date().toISOString();
    return {
      timeUnixNano: isoToNano(ts),
      severityText: "INFO",
      body: { stringValue: JSON.stringify(rec) },
      attributes: [
        attrStr("event.name", eventName),
        attrStr(
          "agent_introspection.schema",
          String(rec["schema"] ?? HOOK_EVENT_SCHEMA),
        ),
        attrStr("agent_introspection.event_id", String(rec["event_id"] ?? "")),
      ],
    };
  });
  return Buffer.from(
    JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              attrStr("service.name", "agent-introspection"),
              attrStr("host.name", hostId),
              attrStr(
                "agent_introspection.cli_version",
                `relay-${relayVersion}`,
              ),
            ],
          },
          scopeLogs: [
            {
              scope: { name: "agent-introspection.spool" },
              logRecords: entries,
            },
          ],
        },
      ],
    }),
    "utf8",
  );
}
