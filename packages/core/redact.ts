import {
  redactCoreSecrets,
  redactHomePaths,
  redactOpaqueTokens,
} from "../../telemetry/protocol/redact";

export * from "../../telemetry/protocol/redact";
export * from "./redact-sql";

const PADDED_BASE64_RE =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{20,}={1,2}(?![A-Za-z0-9+/=])/g;
const PLUS_BASE64_RE =
  /(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*\+)(?=[A-Za-z0-9+/]*[A-Za-z])(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9+/=])/g;
const LONG_MIXED_TOKEN_RE =
  /\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b/g;

export function redactEgress(text: string): string {
  return redactHomePaths(redactOpaqueTokens(redactCoreSecrets(text, true)));
}

export function redactLongTokens(text: string): string {
  return text
    .replace(PADDED_BASE64_RE, "[REDACTED]")
    .replace(PLUS_BASE64_RE, "[REDACTED]")
    .replace(LONG_MIXED_TOKEN_RE, "[REDACTED]");
}
