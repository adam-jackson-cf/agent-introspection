import {
  createScanner,
  type Finding,
  type Scanner,
} from "./gitleaks-ts.vendor.mjs";
import {
  isLoopbackOnlyCliSegment,
  shannonEntropy,
  type ExposureMatchSpan,
} from "./redact-match";

const PLACEHOLDER_SECRET_RE =
  /(?:example|dummy|fake|xxxx|placeholder|redacted)/i;
const PERPLEXITY_KEY_RE = /\bpplx-([A-Za-z0-9]{32,})\b/g;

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

function findPerplexitySpans(text: string): ExposureMatchSpan[] {
  if (!text.includes("pplx-")) return [];
  const spans: ExposureMatchSpan[] = [];
  for (const match of text.matchAll(PERPLEXITY_KEY_RE)) {
    const body = match[1] ?? "";
    if (PLACEHOLDER_SECRET_RE.test(match[0]) || shannonEntropy(body) < 3.0) {
      continue;
    }
    const start = match.index ?? 0;
    spans.push({ start, end: start + match[0].length });
  }
  return spans;
}

export function scanGitleaksFindings(text: string): readonly Finding[] {
  if (!text) return [];
  return scanner().scan(text);
}

export function detectGitleaksExposureKinds(text: string): string[] {
  const findings = scanGitleaksFindings(text);
  const kinds: string[] = [];
  for (let i = 0; i < findings.length; i += 1) {
    const kind = findings[i]!.exposureKind;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  if (!kinds.includes("prefixed_key") && findPerplexitySpans(text).length > 0) {
    kinds.push("prefixed_key");
  }
  return kinds;
}

export function findEarliestGitleaksSpan(
  text: string,
): ExposureMatchSpan | null {
  let best: ExposureMatchSpan | null = null;
  for (const f of scanGitleaksFindings(text)) {
    if (best === null || f.startIndex < best.start) {
      best = { start: f.startIndex, end: f.endIndex };
    }
  }
  for (const span of findPerplexitySpans(text)) {
    if (best === null || span.start < best.start) {
      best = span;
    }
  }
  return best;
}

export function redactGitleaksSecrets(text: string): string {
  if (!text) return text;
  let out = scanner().redact(text, { replacement: "[REDACTED]" }).text;
  if (out.includes("pplx-")) {
    out = out.replace(PERPLEXITY_KEY_RE, (full, body: string) =>
      PLACEHOLDER_SECRET_RE.test(full) || shannonEntropy(body) < 3.0
        ? full
        : "[REDACTED]",
    );
  }
  return out;
}
