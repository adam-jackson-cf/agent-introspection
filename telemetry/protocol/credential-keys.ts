/**
 * Credential attribute key classification and value-based exposure detection.
 *
 * Separates true credential attributes (opaque tokens, passwords, secrets) from
 * benign telemetry feature flags (e.g. Codex's `auth.env_openai_api_key_present`
 * boolean attributes) so stripping stays strict without emitting false-positive
 * compromise-tier `cred_attr` safety events.
 */

import type { ProtoAnyValue, ProtoKeyValue } from "./otlp-proto";

const SECRET_KEY_SEGMENTS = new Set([
  "secret",
  "password",
  "passwd",
  "passphrase",
  "credential",
  "credentials",
  "authorization",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "clientsecret",
  "privatekey",
  "cookie",
  "setcookie",
  "bearer",
  "jwt",
]);

const SECRET_KEY_PREFIXES = new Set([
  "api",
  "private",
  "signing",
  "access",
  "secret",
  "encryption",
  "session",
  "client",
]);

const SAFE_TOKEN_METRIC_SEGMENTS = new Set([
  "count",
  "usage",
  "limit",
  "budget",
  "rate",
  "window",
  "size",
  "cost",
  "price",
]);

const SAFE_CRED_META_SUFFIXES = new Set([
  "present",
  "enabled",
  "disabled",
  "attached",
  "configured",
  "required",
]);

const NON_SECRET_LITERALS = new Set([
  "",
  "true",
  "false",
  "0",
  "1",
  "yes",
  "no",
  "none",
  "null",
]);

function splitKeySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isCredentialKey(key: string): boolean {
  const segs = splitKeySegments(key);
  if (segs.length === 0) return false;
  if (SAFE_CRED_META_SUFFIXES.has(segs[segs.length - 1]!)) return false;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i]!;
    if (SECRET_KEY_SEGMENTS.has(seg)) return true;
    if (seg === "key" && i > 0 && SECRET_KEY_PREFIXES.has(segs[i - 1]!)) {
      return true;
    }
  }
  if (segs.includes("token")) {
    return !segs.some((s) => SAFE_TOKEN_METRIC_SEGMENTS.has(s));
  }
  return false;
}

function hasCredentialValue(val: ProtoAnyValue | undefined): boolean {
  if (!val) return false;
  if (typeof val.stringValue === "string") {
    return !NON_SECRET_LITERALS.has(val.stringValue.trim().toLowerCase());
  }
  if (val.bytesValue !== undefined) return val.bytesValue.length > 0;
  const nested = val.arrayValue?.values ?? val.kvlistValue?.values;
  return Array.isArray(nested) && nested.length > 0;
}

export const IDENTITY_STRIPPED_KEYS = new Set([
  "user.email",
  "user.account_id",
  "user.account_uuid",
  "user.id",
  "organization.id",
]);

export function isIdentityStrippedKey(key: string): boolean {
  return IDENTITY_STRIPPED_KEYS.has(key);
}

export function isCredentialAttrExposure(kv: ProtoKeyValue): boolean {
  return isCredentialKey(kv.key) && hasCredentialValue(kv.value);
}
