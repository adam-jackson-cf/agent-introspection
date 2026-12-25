import {
  EgressSanitizationError,
  REDACTED_EGRESS,
  SAFE_EXACT_KEYS,
  redactErrorText as coreRedactErrorText,
  sanitizePayloadWithJson,
} from "../../packages/core/egress";
import {
  CANONICAL_EXPOSURE_KINDS,
  detectExposureKinds,
  redactCoreSecrets,
  SECRET_EXPOSURE_KINDS,
  type ExposureDetector,
} from "../../telemetry/protocol/redact";

export {
  CANONICAL_EXPOSURE_KINDS,
  detectExposureKinds,
  EgressSanitizationError,
  REDACTED_EGRESS,
  redactCoreSecrets,
  SAFE_EXACT_KEYS,
  SECRET_EXPOSURE_KINDS,
  type ExposureDetector,
};

let scrubCounter = 0;

export function egressScrubCount(): number {
  return scrubCounter;
}

export function resetEgressScrubCount(): void {
  scrubCounter = 0;
}

export function redactErrorText(message: string): string {
  const cleaned = coreRedactErrorText(message);
  if (cleaned !== message) scrubCounter += 1;
  return cleaned;
}

export type SanitizeOptions = {
  includeEmails?: boolean;
  serialize?: (value: unknown) => string;
};

const silentWarn = () => undefined;

function defaultFastSerialize(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function runDashboardSanitize(
  body: unknown,
  options: SanitizeOptions,
): { value: unknown; json: string } {
  try {
    const result = sanitizePayloadWithJson(body, {
      includeEmails: options.includeEmails ?? false,
      warn: silentWarn,
      dumps: options.serialize ?? defaultFastSerialize,
    });
    if (result.audit.scrubbed_fields > 0) {
      scrubCounter += result.audit.scrubbed_fields;
    }
    return { value: result.value, json: result.json };
  } catch (error) {
    if (error instanceof EgressSanitizationError) {
      scrubCounter += 1;
    }
    throw error;
  }
}

export function sanitizeResponsePayload(
  body: unknown,
  options: SanitizeOptions = {},
): unknown {
  return runDashboardSanitize(body, options).value;
}

export function sanitizeResponseJson(
  body: unknown,
  options: SanitizeOptions = {},
): string {
  return runDashboardSanitize(body, options).json;
}
