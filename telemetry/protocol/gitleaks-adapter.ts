/**
 * Adapter integrating the vendored zero-dependency `gitleaks-ts` engine
 * (`adam-jackson-cf/gitleaks-ts`, compiled from Gitleaks v8.30.1) with
 * Agent Introspection's local-dev policies (localhost curl allowance and
 * placeholder suppression).
 */

import {
  createScanner,
  type Finding,
  type Scanner,
} from "./gitleaks-ts.vendor.mjs";
import {
  isLoopbackOnlyCliSegment,
  type ExposureMatchSpan,
} from "./redact-match";

const PLACEHOLDER_SECRET_RE =
  /(?:example|dummy|fake|xxxx|placeholder|redacted)/i;

let cachedScanner: Scanner | null = null;

function shouldKeepFinding(finding: Finding): boolean {
  if (PLACEHOLDER_SECRET_RE.test(finding.secret)) return false;
  if (
    finding.ruleId === "curl-auth-user" &&
    isLoopbackOnlyCliSegment(finding.line)
  ) {
    return false;
  }
  return true;
}

function scanner(): Scanner {
  if (cachedScanner === null) {
    cachedScanner = createScanner({
      decodeDepth: 1,
      ignoreGitleaksAllow: true,
      filterFinding: shouldKeepFinding,
    });
  }
  return cachedScanner;
}

export function scanGitleaksFindings(text: string): readonly Finding[] {
  if (!text) return [];
  return scanner().scan(text);
}

export function detectGitleaksExposureKinds(text: string): string[] {
  const findings = scanGitleaksFindings(text);
  if (findings.length === 0) return [];
  const kinds: string[] = [];
  for (let i = 0; i < findings.length; i += 1) {
    const kind = findings[i]!.exposureKind;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
}

export function findEarliestGitleaksSpan(
  text: string,
): ExposureMatchSpan | null {
  const findings = scanGitleaksFindings(text);
  if (findings.length === 0) return null;
  let bestStart = findings[0]!.secretStart;
  let bestEnd = findings[0]!.secretEnd;
  for (let i = 1; i < findings.length; i += 1) {
    const f = findings[i]!;
    if (f.secretStart < bestStart) {
      bestStart = f.secretStart;
      bestEnd = f.secretEnd;
    }
  }
  return { start: bestStart, end: bestEnd };
}

export function redactGitleaksSecrets(text: string): string {
  if (!text) return text;
  return scanner().redact(text, { replacement: "[REDACTED]" }).text;
}
