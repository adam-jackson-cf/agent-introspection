import type { ProtoAnyValue, ProtoKeyValue } from "./otlp-proto";

export function anyToString(val: ProtoAnyValue | undefined): string {
  if (!val) return "";
  if (typeof val.stringValue === "string") return val.stringValue;
  if (typeof val.intValue === "string") return val.intValue;
  if (typeof val.doubleValue === "number") return String(val.doubleValue);
  if (typeof val.boolValue === "boolean")
    return val.boolValue ? "true" : "false";
  return "";
}

export function getAttr(attrs: ProtoKeyValue[], key: string): string {
  for (const kv of attrs) {
    if (kv.key === key) return anyToString(kv.value);
  }
  return "";
}

export function upsertAttr<
  T extends { key?: unknown; value?: unknown } = ProtoKeyValue,
>(attrs: T[], key: string, value: T["value"]): void {
  for (const item of attrs) {
    if (item.key === key) {
      item.value = value;
      return;
    }
  }
  attrs.push({ key, value } as T);
}

export const upsertOtlpJsonAttr = upsertAttr;

export function parseStringArrayJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}
