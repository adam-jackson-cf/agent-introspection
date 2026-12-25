import type { CanonicalEvent } from "../protocol/canonical";
import { normalizeHostName as normHost } from "../protocol/host-name";
import {
  decodeExportLogsRequest,
  encodeExportLogsRequest,
  type ProtoAnyValue,
  type ProtoKeyValue,
  type ProtoLogRecord,
} from "../protocol/otlp-proto";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
} from "../protocol/otlp-scrub";
import { getProtoAttr } from "./enrich-common";
import {
  enrichCodexProtoLog,
  jsonLogTimestamp,
} from "./enrich-otlp-log-dispatch";

function enrichProtoLogRequest(
  scrubbedBody: Buffer,
  defaultHostId: string,
  promptExport: boolean,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const req = decodeExportLogsRequest(scrubbedBody);
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  for (const rl of req.resourceLogs) {
    const resAttrs = rl.resource?.attributes ?? [];
    const svc = getProtoAttr(resAttrs, "service.name");
    const host = normHost(getProtoAttr(resAttrs, "host.name") || defaultHostId);
    for (const sl of rl.scopeLogs) {
      for (const lr of sl.logRecords) {
        const res = enrichCodexProtoLog({
          lr,
          serviceName: svc,
          hostId: host,
          promptExport,
        });
        canonicalEvents.push(...res.canonical);
        driftWarnings.push(...res.driftWarnings);
      }
    }
  }
  return {
    body: encodeExportLogsRequest(req),
    canonicalEvents,
    driftWarnings,
  };
}

function enrichJsonLogEntry(params: {
  lr: Record<string, unknown>;
  svc: string;
  host: string;
  promptExport: boolean;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
}): void {
  const { lr, svc, host, promptExport, canonicalEvents, driftWarnings } =
    params;
  const protoRec: ProtoLogRecord = {
    attributes: Array.isArray(lr["attributes"])
      ? (lr["attributes"] as ProtoKeyValue[])
      : [],
    unknown: [],
    ...(lr["body"] && typeof lr["body"] === "object"
      ? { body: { ...(lr["body"] as ProtoAnyValue) } }
      : {}),
    ...(typeof lr["eventName"] === "string"
      ? { eventName: lr["eventName"] }
      : {}),
  };
  const res = enrichCodexProtoLog({
    lr: protoRec,
    serviceName: svc,
    hostId: host,
    promptExport,
    eventTs: jsonLogTimestamp(lr),
  });
  lr["attributes"] = protoRec.attributes;
  if (protoRec.body) lr["body"] = protoRec.body;
  canonicalEvents.push(...res.canonical);
  driftWarnings.push(...res.driftWarnings);
}

function enrichJsonResourceLogs(params: {
  rl: Record<string, unknown>;
  defaultHostId: string;
  promptExport: boolean;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
}): void {
  const { rl, defaultHostId, promptExport, canonicalEvents, driftWarnings } =
    params;
  const resObj = rl["resource"] as Record<string, unknown> | undefined;
  const resAttrs = Array.isArray(resObj?.["attributes"])
    ? (resObj["attributes"] as ProtoKeyValue[])
    : [];
  const svc = getProtoAttr(resAttrs, "service.name");
  const host = getProtoAttr(resAttrs, "host.name") || defaultHostId;
  const scopeLogs = Array.isArray(rl["scopeLogs"])
    ? (rl["scopeLogs"] as Array<Record<string, unknown>>)
    : [];
  for (const sl of scopeLogs) {
    const records = Array.isArray(sl?.["logRecords"])
      ? (sl["logRecords"] as Array<Record<string, unknown>>)
      : [];
    for (const lr of records) {
      enrichJsonLogEntry({
        lr,
        svc,
        host,
        promptExport,
        canonicalEvents,
        driftWarnings,
      });
    }
  }
}

function enrichJsonLogRequest(
  scrubbedBody: Buffer,
  defaultHostId: string,
  promptExport: boolean,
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
  const resourceLogs = Array.isArray(doc["resourceLogs"])
    ? (doc["resourceLogs"] as Array<Record<string, unknown>>)
    : [];
  for (const rl of resourceLogs) {
    enrichJsonResourceLogs({
      rl,
      defaultHostId,
      promptExport,
      canonicalEvents,
      driftWarnings,
    });
  }
  return {
    body: Buffer.from(JSON.stringify(doc), "utf8"),
    canonicalEvents,
    driftWarnings,
  };
}

export function processIncomingOtlpLogs(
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
    ? scrubOtlpLogsProtobuf(payload, options)
    : scrubOtlpLogsJson(payload, options);
  const enriched = isProto
    ? enrichProtoLogRequest(scrubbed.body, options.hostId, options.promptExport)
    : enrichJsonLogRequest(scrubbed.body, options.hostId, options.promptExport);
  return {
    ...enriched,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}
