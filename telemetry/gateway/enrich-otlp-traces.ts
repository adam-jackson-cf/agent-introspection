import type { CanonicalEvent } from "../protocol/canonical";
import { normalizeHostName as normHost } from "../protocol/host-name";
import {
  decodeExportTracesRequest,
  encodeExportTracesRequest,
  type ProtoSpan,
} from "../protocol/otlp-proto";
import {
  scrubOtlpMetricsJson,
  scrubOtlpMetricsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
} from "../protocol/otlp-scrub";
import {
  flattenProtoAttrs,
  getProtoAttr,
  kvListToMap,
  nanosToIso,
} from "./enrich-common";
import {
  enrichAndStripJsonSpanPreviews,
  enrichAndStripProtoSpanPreviews,
  normalizeSpanByService,
} from "./enrich-span-normalize";

function protoSpanTiming(span: ProtoSpan): {
  ts: string;
  durationMs: number;
} {
  let startNs = 0n;
  let endNs = 0n;
  for (const f of span.unknown) {
    if (f.wireType !== 1 || f.raw.length !== 8) continue;
    if (f.fieldNumber === 7) startNs = f.raw.readBigUInt64LE(0);
    else if (f.fieldNumber === 8) endNs = f.raw.readBigUInt64LE(0);
  }
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  return { ts: nanosToIso(startNs > 0n ? startNs : undefined), durationMs };
}

function protoSpanStatusError(span: ProtoSpan): string {
  if (span.status?.message) return span.status.message;
  for (const f of span.status?.unknown ?? []) {
    if (f.fieldNumber === 3 && f.wireType === 0 && f.raw[0] === 2) {
      return "error";
    }
  }
  return "";
}

function protoSpanHasParent(span: ProtoSpan): boolean {
  return span.unknown.some(
    (f) => f.fieldNumber === 4 && f.wireType === 2 && f.raw.length > 0,
  );
}

function extractCanonicalProtoSpan(
  sp: ProtoSpan,
  svc: string,
  host: string,
): { canonical: CanonicalEvent[]; drift: string[] } {
  enrichAndStripProtoSpanPreviews(sp);
  const timing = protoSpanTiming(sp);
  return normalizeSpanByService({
    svc,
    name: sp.name ?? "",
    ts: timing.ts,
    durationMs: timing.durationMs,
    statusError: protoSpanStatusError(sp),
    hasParent: protoSpanHasParent(sp),
    attrs: flattenProtoAttrs(sp.attributes),
    host,
  });
}

function extractCanonicalProtoTraces(
  scrubbedBody: Buffer,
  defaultHostId: string,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const req = decodeExportTracesRequest(scrubbedBody);
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  for (const rs of req.resourceSpans) {
    const resAttrs = rs.resource?.attributes ?? [];
    const svc = getProtoAttr(resAttrs, "service.name") || "unknown";
    const host = normHost(getProtoAttr(resAttrs, "host.name") || defaultHostId);
    for (const ss of rs.scopeSpans) {
      for (const sp of ss.spans) {
        const res = extractCanonicalProtoSpan(sp, svc, host);
        canonicalEvents.push(...res.canonical);
        driftWarnings.push(...res.drift);
      }
    }
  }
  return {
    body: encodeExportTracesRequest(req),
    canonicalEvents,
    driftWarnings,
  };
}

function parseJsonNano(raw: unknown): bigint {
  if (typeof raw !== "string" && typeof raw !== "number") return 0n;
  try {
    return typeof raw === "number" ? BigInt(Math.trunc(raw)) : BigInt(raw);
  } catch {
    return 0n;
  }
}

function jsonSpanStatusError(st: Record<string, unknown> | undefined): string {
  if (!st) return "";
  if (typeof st["message"] === "string" && st["message"]) return st["message"];
  const code = st["code"];
  if (code === 2 || code === "STATUS_CODE_ERROR" || code === "ERROR") {
    return "error";
  }
  return "";
}

function extractCanonicalJsonSpan(
  sp: Record<string, unknown>,
  svc: string,
  host: string,
): { canonical: CanonicalEvent[]; drift: string[] } {
  enrichAndStripJsonSpanPreviews(sp);
  const startNs = parseJsonNano(sp["startTimeUnixNano"]);
  const endNs = parseJsonNano(sp["endTimeUnixNano"]);
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  const st = sp["status"] as Record<string, unknown> | undefined;
  return normalizeSpanByService({
    svc,
    name: String(sp["name"] ?? ""),
    ts: nanosToIso(startNs > 0n ? startNs : undefined),
    durationMs,
    statusError: jsonSpanStatusError(st),
    hasParent: Boolean(
      typeof sp["parentSpanId"] === "string" && sp["parentSpanId"].trim(),
    ),
    attrs: kvListToMap(sp["attributes"]),
    host,
  });
}

function collectJsonResourceSpans(
  rs: Record<string, unknown>,
  defaultHostId: string,
  canonicalEvents: CanonicalEvent[],
  driftWarnings: string[],
): void {
  const resObj = rs["resource"] as Record<string, unknown> | undefined;
  const resMap = kvListToMap(resObj?.["attributes"]);
  const svc = String(resMap["service.name"] ?? "unknown");
  const host = normHost(String(resMap["host.name"] ?? "") || defaultHostId);
  const scopeSpans = Array.isArray(rs["scopeSpans"])
    ? (rs["scopeSpans"] as Array<Record<string, unknown>>)
    : [];
  for (const ss of scopeSpans) {
    const spans = Array.isArray(ss?.["spans"])
      ? (ss["spans"] as Array<Record<string, unknown>>)
      : [];
    for (const sp of spans) {
      const res = extractCanonicalJsonSpan(sp, svc, host);
      canonicalEvents.push(...res.canonical);
      driftWarnings.push(...res.drift);
    }
  }
}

function extractCanonicalJsonTraces(
  scrubbedBody: Buffer,
  defaultHostId: string,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const doc = JSON.parse(scrubbedBody.toString("utf8")) as Record<
    string,
    unknown
  >;
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  const resourceSpans = Array.isArray(doc["resourceSpans"])
    ? (doc["resourceSpans"] as Array<Record<string, unknown>>)
    : [];
  for (const rs of resourceSpans) {
    collectJsonResourceSpans(rs, defaultHostId, canonicalEvents, driftWarnings);
  }
  return {
    body: Buffer.from(JSON.stringify(doc), "utf8"),
    canonicalEvents,
    driftWarnings,
  };
}

export function processIncomingOtlpTraces(
  payload: Buffer,
  contentType: string,
  options: { hostId: string; promptExport: boolean },
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
  scrubbedCount: number;
} {
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubbed = isProto
    ? scrubOtlpTracesProtobuf(payload, options)
    : scrubOtlpTracesJson(payload, options);
  const extracted = isProto
    ? extractCanonicalProtoTraces(scrubbed.body, options.hostId)
    : extractCanonicalJsonTraces(scrubbed.body, options.hostId);
  return {
    body: extracted.body,
    canonicalEvents: extracted.canonicalEvents,
    driftWarnings: extracted.driftWarnings,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}

export function processIncomingOtlpMetrics(
  payload: Buffer,
  contentType: string,
  options: { hostId: string; promptExport: boolean },
): {
  body: Buffer;
  scrubbedCount: number;
} {
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubbed = isProto
    ? scrubOtlpMetricsProtobuf(payload, options)
    : scrubOtlpMetricsJson(payload, options);
  return {
    body: scrubbed.body,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}
