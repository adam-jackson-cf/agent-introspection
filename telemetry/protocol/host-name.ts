/**
 * Hostname normalization helpers for OTLP resource attributes and canonical events.
 */

import type { ProtoKeyValue } from "./otlp-proto";

/** Strip trailing `.local` mDNS suffix so macOS OTel SDKs match short `hostId`. */
export function normalizeHostName(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.toLowerCase().endsWith(".local")
    ? trimmed.slice(0, -6)
    : trimmed;
}

/** Ensure `host.name` is set on OTLP resource attributes without a trailing `.local` suffix. */
export function applyNormalizedHostAttr(
  attrs: ProtoKeyValue[],
  fallbackHostId: string | undefined,
): void {
  const idx = attrs.findIndex((kv) => kv.key === "host.name");
  const existing =
    idx >= 0 && typeof attrs[idx]?.value?.stringValue === "string"
      ? attrs[idx]!.value.stringValue
      : "";
  const normalized = normalizeHostName(existing || fallbackHostId || "");
  if (!normalized) return;
  if (idx >= 0) {
    if (normalized !== existing) {
      attrs[idx]!.value = { stringValue: normalized };
    }
    return;
  }
  attrs.push({ key: "host.name", value: { stringValue: normalized } });
}
