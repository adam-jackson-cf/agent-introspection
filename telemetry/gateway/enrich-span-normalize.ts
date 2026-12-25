import type { CanonicalEvent } from "../protocol/canonical";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";
import type { ProtoKeyValue, ProtoSpan } from "../protocol/otlp-proto";
import {
  applyAgyCommandShape,
  canonicalServiceName,
  getProtoAttr,
  kvListToMap,
  parseJsonStringArray,
  upsertJsonAttr,
  upsertProtoAttr,
} from "./enrich-common";
import {
  correlateClaudeLlmSpan,
  correlateClaudeTurnSpan,
  correlateCodexSpanDuration,
  correlateNativeToolResults,
} from "./enrich-correlation";
import {
  agyNormalizer,
  normalizeClaudeLlmSpan,
  normalizeNativeModelSpan,
  normalizeNativeToolSpan,
  normalizeNativeTurnSpan,
  normalizeSpanSafetyEvents,
} from "./normalizers";

const SPAN_PREVIEW_KEYS = new Set([
  "agy.command.preview",
  "x.command_preview",
  "command_preview",
]);

function appendSpanSafetyEvents(
  canonical: CanonicalEvent[],
  nativeInput: {
    harness: string;
    name: string;
    ts: string;
    durationMs: number;
    statusError: string;
    hasParent: boolean;
    attrs: Record<string, string | number | boolean>;
  },
  ctx: {
    hostId: string;
    harnessVersion: string;
    sourceMode: "relay_proxy";
    promptExport: boolean;
  },
): CanonicalEvent[] {
  if (canonical.some((e) => e.event_type === "safety_event")) return canonical;
  const safety = normalizeSpanSafetyEvents(nativeInput, ctx);
  return safety.length > 0 ? [...canonical, ...safety] : canonical;
}

export function normalizeSpanByService(params: {
  svc: string;
  name: string;
  ts: string;
  durationMs: number;
  statusError: string;
  hasParent: boolean;
  attrs: Record<string, string | number | boolean>;
  host: string;
}): { canonical: CanonicalEvent[]; drift: string[] } {
  const ctx = {
    hostId: params.host,
    harnessVersion: "unknown",
    sourceMode: "relay_proxy" as const,
    promptExport: false,
  };
  const canonicalSvc = canonicalServiceName(params.svc);
  const nativeInput = {
    harness: canonicalSvc,
    name: params.name,
    ts: params.ts,
    durationMs: params.durationMs,
    statusError: params.statusError,
    hasParent: params.hasParent,
    attrs: params.attrs,
  };
  if (canonicalSvc === "antigravity-cli" || canonicalSvc === "agy") {
    const agyRes = agyNormalizer.normalize(
      {
        name: params.name,
        ts: params.ts,
        durationMs: params.durationMs,
        attrs: params.attrs,
      },
      ctx,
    );
    return {
      canonical: appendSpanSafetyEvents(agyRes.events, nativeInput, ctx),
      drift: agyRes.driftWarnings,
    };
  }
  if (canonicalSvc.startsWith("codex") && params.name === "handle_responses") {
    const codexUpdates = correlateCodexSpanDuration(
      canonicalSvc,
      params.attrs,
      params.durationMs,
    );
    return {
      canonical: appendSpanSafetyEvents(codexUpdates, nativeInput, ctx),
      drift: [],
    };
  }
  const turnRes = normalizeNativeTurnSpan(nativeInput, ctx);
  if (turnRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateClaudeTurnSpan(turnRes.events),
        nativeInput,
        ctx,
      ),
      drift: turnRes.driftWarnings,
    };
  }
  const claudeLlmRes = normalizeClaudeLlmSpan(nativeInput, ctx);
  if (claudeLlmRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateClaudeLlmSpan(claudeLlmRes.events, params.attrs),
        nativeInput,
        ctx,
      ),
      drift: claudeLlmRes.driftWarnings,
    };
  }
  const toolRes = normalizeNativeToolSpan(nativeInput, ctx);
  if (toolRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateNativeToolResults(toolRes.events),
        nativeInput,
        ctx,
      ),
      drift: toolRes.driftWarnings,
    };
  }
  const res = normalizeNativeModelSpan(nativeInput, ctx);
  return {
    canonical: appendSpanSafetyEvents(res.events, nativeInput, ctx),
    drift: res.driftWarnings,
  };
}

function enrichProtoSpanExposureTier(attrs: ProtoKeyValue[]): void {
  if (!getProtoAttr(attrs, "x.exposure_kinds")) return;
  const rawSeg = Number(
    getProtoAttr(attrs, "x.segments") ||
      getProtoAttr(attrs, "agy.command.segments"),
  );
  const tier = classifyExposureTier({
    targets: parseJsonStringArray(
      getProtoAttr(attrs, "x.targets") ||
        getProtoAttr(attrs, "agy.targets") ||
        getProtoAttr(attrs, "agy.tool.targets"),
    ),
    snippet: getProtoAttr(attrs, "x.exposure_snippet"),
    commandHead:
      getProtoAttr(attrs, "x.command_head") ||
      getProtoAttr(attrs, "agy.command.head"),
    commandSub:
      getProtoAttr(attrs, "x.command_sub") ||
      getProtoAttr(attrs, "agy.command.sub"),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
  upsertProtoAttr(attrs, "x.exposure_tier", { stringValue: tier });
}

export function enrichAndStripProtoSpanPreviews(sp: ProtoSpan): void {
  const preview =
    getProtoAttr(sp.attributes, "agy.command.preview") ||
    getProtoAttr(sp.attributes, "x.command_preview") ||
    getProtoAttr(sp.attributes, "command_preview");
  if (preview && !getProtoAttr(sp.attributes, "agy.command.head")) {
    const shape = commandShape(preview);
    if (shape.head) {
      upsertProtoAttr(sp.attributes, "agy.command.head", {
        stringValue: shape.head,
      });
    }
    if (shape.sub) {
      upsertProtoAttr(sp.attributes, "agy.command.sub", {
        stringValue: shape.sub,
      });
    }
    upsertProtoAttr(sp.attributes, "agy.command.segments", {
      intValue: String(shape.segments),
    });
    upsertProtoAttr(sp.attributes, "agy.command.gate_bypass", {
      boolValue: detectGateBypass(preview, shape.head) === 1,
    });
    upsertProtoAttr(sp.attributes, "agy.command.gate_run", {
      boolValue: shape.gate_run === 1,
    });
    upsertProtoAttr(sp.attributes, "agy.command.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
  }
  enrichProtoSpanExposureTier(sp.attributes);
  sp.attributes = sp.attributes.filter((kv) => !SPAN_PREVIEW_KEYS.has(kv.key));
}

function firstMapString(
  map: Record<string, string | number | boolean>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = map[key];
    if (typeof val === "string" && val) return val;
  }
  return "";
}

function enrichJsonSpanExposureTier(
  rawAttrs: Array<Record<string, unknown>>,
  map: Record<string, string | number | boolean>,
): void {
  if (!firstMapString(map, ["x.exposure_kinds"])) return;
  const rawSeg = Number(map["x.segments"] ?? map["agy.command.segments"] ?? 0);
  const tier = classifyExposureTier({
    targets: parseJsonStringArray(
      firstMapString(map, ["x.targets", "agy.targets", "agy.tool.targets"]),
    ),
    snippet: firstMapString(map, ["x.exposure_snippet"]),
    commandHead: firstMapString(map, ["x.command_head", "agy.command.head"]),
    commandSub: firstMapString(map, ["x.command_sub", "agy.command.sub"]),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
  upsertJsonAttr(rawAttrs, "x.exposure_tier", { stringValue: tier });
}

export function enrichAndStripJsonSpanPreviews(
  sp: Record<string, unknown>,
): void {
  if (!Array.isArray(sp["attributes"])) return;
  const rawAttrs = sp["attributes"] as Array<Record<string, unknown>>;
  const map = kvListToMap(rawAttrs);
  const preview = firstMapString(map, [
    "agy.command.preview",
    "x.command_preview",
    "command_preview",
  ]);
  applyAgyCommandShape(rawAttrs, preview);
  enrichJsonSpanExposureTier(rawAttrs, map);
  sp["attributes"] = rawAttrs.filter(
    (kv) => !SPAN_PREVIEW_KEYS.has(String(kv["key"] ?? "")),
  );
}
