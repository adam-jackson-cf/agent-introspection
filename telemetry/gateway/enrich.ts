import type { CanonicalEvent, RelaySpoolItem } from "../protocol/canonical";
import { scrubOtlpTracesJson } from "../protocol/otlp-scrub";
import {
  buildCanonicalV1Otlp,
  canonicalServiceName,
  computeCanonicalEventId,
  redactErrorHeader,
} from "./enrich-common";
import {
  buildHookOtlpEnvelope,
  enrichAgySpanItem,
  enrichHookRecord,
} from "./enrich-hooks";
import { processIncomingOtlpLogs } from "./enrich-otlp-logs";
import {
  processIncomingOtlpMetrics,
  processIncomingOtlpTraces,
} from "./enrich-otlp-traces";

export {
  buildCanonicalV1Otlp,
  canonicalServiceName,
  computeCanonicalEventId,
  processIncomingOtlpLogs,
  processIncomingOtlpMetrics,
  processIncomingOtlpTraces,
  redactErrorHeader,
};

export interface EnrichBatchResult {
  otlpLogsPayloads: Array<{ body: Buffer; contentType: string }>;
  otlpTracesPayloads: Array<{ body: Buffer; contentType: string }>;
  otlpMetricsPayloads: Array<{ body: Buffer; contentType: string }>;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
  scrubbedCount: number;
}

interface BatchAccum {
  result: EnrichBatchResult;
  hookRecords: Array<Record<string, unknown>>;
  agyResourceSpans: Array<Record<string, unknown>>;
  agyResourceLogs: Array<Record<string, unknown>>;
  scope: { name: string; version: string };
  promptExport: boolean;
}

function handleBufferedOtlpItem(
  item: RelaySpoolItem,
  itemHost: string,
  acc: BatchAccum,
): void {
  const raw = Buffer.from(String(item.payload["body_base64"] ?? ""), "base64");
  const contentType = String(
    item.payload["content_type"] ?? "application/json",
  );
  if (item.kind === "otlp_metrics") {
    const processed = processIncomingOtlpMetrics(raw, contentType, {
      hostId: itemHost,
      promptExport: acc.promptExport,
    });
    acc.result.otlpMetricsPayloads.push({ body: processed.body, contentType });
    acc.result.scrubbedCount += processed.scrubbedCount;
    return;
  }
  if (item.kind === "otlp_traces") {
    const processed = processIncomingOtlpTraces(raw, contentType, {
      hostId: itemHost,
      promptExport: acc.promptExport,
    });
    acc.result.otlpTracesPayloads.push({ body: processed.body, contentType });
    acc.result.canonicalEvents.push(...processed.canonicalEvents);
    acc.result.driftWarnings.push(...processed.driftWarnings);
    acc.result.scrubbedCount += processed.scrubbedCount;
    return;
  }
  const processed = processIncomingOtlpLogs(raw, contentType, {
    hostId: itemHost,
    promptExport: acc.promptExport,
  });
  acc.result.otlpLogsPayloads.push({ body: processed.body, contentType });
  acc.result.canonicalEvents.push(...processed.canonicalEvents);
  acc.result.driftWarnings.push(...processed.driftWarnings);
  acc.result.scrubbedCount += processed.scrubbedCount;
}

function handleAgyBatchItem(
  item: RelaySpoolItem,
  itemHost: string,
  acc: BatchAccum,
): void {
  const list = Array.isArray(item.payload["items"])
    ? (item.payload["items"] as Array<Record<string, unknown>>)
    : [];
  if (item.kind === "agy_span") {
    for (const sp of list) {
      acc.result.canonicalEvents.push(
        ...enrichAgySpanItem(sp, itemHost, acc.promptExport),
      );
    }
    acc.agyResourceSpans.push({
      resource: item.payload["resource"],
      scopeSpans: [{ scope: acc.scope, spans: list }],
    });
    return;
  }
  for (const lr of list) {
    if (Array.isArray(lr["attributes"])) {
      lr["attributes"] = (
        lr["attributes"] as Array<Record<string, unknown>>
      ).filter((kv) => kv["key"] !== "agy.command.preview");
    }
  }
  acc.agyResourceLogs.push({
    resource: item.payload["resource"],
    scopeLogs: [{ scope: acc.scope, logRecords: list }],
  });
}

function routeRelayItem(
  item: RelaySpoolItem,
  defaultHost: string,
  acc: BatchAccum,
): void {
  const itemHost = item.host_id || defaultHost;
  if (item.kind === "hook_event") {
    const { enriched, canonical, driftWarnings } = enrichHookRecord(
      item.payload,
      itemHost,
      acc.promptExport,
    );
    acc.hookRecords.push(enriched);
    acc.result.canonicalEvents.push(...canonical);
    acc.result.driftWarnings.push(...driftWarnings);
  } else if (item.kind === "spool_status") {
    acc.hookRecords.push(item.payload);
  } else if (item.kind === "agy_span" || item.kind === "agy_log") {
    handleAgyBatchItem(item, itemHost, acc);
  } else if (item.kind === "omp_prompt") {
    const otlpBody = item.payload["otlpBody"];
    if (otlpBody && typeof otlpBody === "object") {
      const processed = processIncomingOtlpLogs(
        Buffer.from(JSON.stringify(otlpBody), "utf8"),
        "application/json",
        { hostId: itemHost, promptExport: acc.promptExport },
      );
      acc.result.otlpLogsPayloads.push({
        body: processed.body,
        contentType: "application/json",
      });
      acc.result.canonicalEvents.push(...processed.canonicalEvents);
      acc.result.driftWarnings.push(...processed.driftWarnings);
      acc.result.scrubbedCount += processed.scrubbedCount;
    }
  } else {
    handleBufferedOtlpItem(item, itemHost, acc);
  }
}

export function processRelayBatch(params: {
  hostId: string;
  relayVersion: string;
  items: RelaySpoolItem[];
  promptExport: boolean;
}): EnrichBatchResult {
  const acc: BatchAccum = {
    result: {
      otlpLogsPayloads: [],
      otlpTracesPayloads: [],
      otlpMetricsPayloads: [],
      canonicalEvents: [],
      driftWarnings: [],
      scrubbedCount: 0,
    },
    hookRecords: [],
    agyResourceSpans: [],
    agyResourceLogs: [],
    scope: { name: "agent-introspection.relay", version: params.relayVersion },
    promptExport: params.promptExport,
  };
  for (const item of params.items) routeRelayItem(item, params.hostId, acc);
  if (acc.hookRecords.length > 0) {
    acc.result.otlpLogsPayloads.push({
      body: buildHookOtlpEnvelope(
        params.hostId,
        params.relayVersion,
        acc.hookRecords,
      ),
      contentType: "application/json",
    });
  }
  if (acc.agyResourceSpans.length > 0) {
    const scrubbed = scrubOtlpTracesJson(
      Buffer.from(
        JSON.stringify({ resourceSpans: acc.agyResourceSpans }),
        "utf8",
      ),
      { hostId: params.hostId, promptExport: params.promptExport },
    );
    acc.result.scrubbedCount += scrubbed.stats.fieldsStripped;
    acc.result.otlpTracesPayloads.push({
      body: scrubbed.body,
      contentType: "application/json",
    });
  }
  if (acc.agyResourceLogs.length > 0) {
    const processed = processIncomingOtlpLogs(
      Buffer.from(
        JSON.stringify({ resourceLogs: acc.agyResourceLogs }),
        "utf8",
      ),
      "application/json",
      { hostId: params.hostId, promptExport: params.promptExport },
    );
    acc.result.scrubbedCount += processed.scrubbedCount;
    acc.result.otlpLogsPayloads.push({
      body: processed.body,
      contentType: "application/json",
    });
    acc.result.canonicalEvents.push(...processed.canonicalEvents);
    acc.result.driftWarnings.push(...processed.driftWarnings);
  }
  return acc.result;
}
