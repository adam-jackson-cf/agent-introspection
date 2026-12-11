/**
 * Edge-side safe metadata extraction: argument hashing, target path extraction,
 * scrubbed command preview, failure signatures, and exposure detection.
 */

import { createHash } from "node:crypto";
import { commandShape, detectGateBypass } from "../../ingest/src/command-shape";
import {
  buildExposureSnippet,
  detectExposureKinds,
  detectSecretKinds,
  redactCoreSecrets,
  redactEmails,
  redactHomePaths,
  redactOpaqueTokens,
  sanitizeTarget,
} from "./redact-core";

export const MAX_TARGETS = 20;
export const TARGET_CHARS = 300;
export const SIGNATURE_CHARS = 80;
export const COMMAND_PREVIEW_CHARS = 512;

const PATH_TOKEN_RE =
  /^[~.]{0,2}\/?[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*\/?$/;
const FILE_EXTENSION_RE =
  /\.(md|py|ts|tsx|js|mjs|json|jsonl|toml|ya?ml|sh|sql|txt|lock|css|html|rs|go|sqlite3?|cfg|ini|csv|xml|plist|log)$/;
const SENSITIVE_BASENAME_RE =
  /^(?:\.env(?:\.[A-Za-z0-9_.-]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[A-Za-z0-9_.@+-]+\.(?:pem|key|p12|pfx))$/i;
const NUMBER_RE = /^[0-9.]+$/;
const LEADING_QUOTE_RE = /^["']+/;
const TRAILING_QUOTE_RE = /["';,)]+$/;
const PATCH_FILE_RE = /\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)/g;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const OUTPUT_NOISE_RE =
  /^(Chunk ID|Wall time|Process exited|Exit code|Original token count|Output:|Script completed|Script running)/;
const DIAGNOSTIC_RE =
  /(error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid|not found)/i;
const DIAGNOSTIC_TAIL_RE =
  /((error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid|not found).*)/i;
const EXCEPTION_LINE_RE =
  /^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception|Exit|Interrupt)(\s*\[[A-Z_]+\])?(:|$)/;
const GENERIC_LINE_RE =
  /^\s*(Traceback \(most recent call last\):|triggerUncaughtException\(|at |File "|node:internal|throw |raise |Script (failed|error:?)\s*$|error: script "[^"]*" exited|={3,}|- Status: failed)/;
const DIGITS_RE = /[0-9a-f]{8,}|\d+/g;
const QUOTED_LITERAL_RE =
  /(?<![A-Za-z0-9_])'((?:[^'\\]|\\.)*)'(?![A-Za-z0-9_])|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const TRIVIAL_QUOTED_RE = /^[a-z][a-z0-9_.-]{0,11}$/;
const ASSERTION_LINE_RE =
  /(?:assertion|\bassert\b|\bexpected\b|\breceived\b|\bactual\b)|==|!=/i;
const STRUCTURED_TOKEN_RES: readonly RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]{6,})?\b/g,
  /(?<![/\w~])(?:[A-Za-z0-9+/]{16,}={1,2}|[A-Za-z0-9+/=_-]*\+[A-Za-z0-9+/=_-]{15,})(?![/\w])/g,
];
const OPAQUE_SIG_TOKEN_RE =
  /(?<![/\w~])(?!0x[0-9a-fA-F]+\b)(?=[A-Za-z0-9+/=_-]*[A-Z])(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[0-9])[A-Za-z0-9+/=_-]{16,}(?![/\w])/g;

const PATH_KEYS = [
  "path",
  "file_path",
  "notebook_path",
  "Path",
  "TargetFile",
  "filepath",
  "AbsolutePath",
  "SearchPath",
  "DirectoryPath",
] as const;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>);
    keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      sorted[key] = sortJsonValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalArguments(value: unknown): string {
  try {
    return JSON.stringify(sortJsonValue(value)) ?? "null";
  } catch {
    return String(value);
  }
}

export function argumentsHash(canonical: string): string {
  return sha256Hex(canonical).slice(0, 16);
}

export function commandTextFromArgs(args: unknown): string {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return "";
  }
  const obj = args as Record<string, unknown>;
  for (const key of ["command", "cmd", "CommandLine"]) {
    const value = obj[key];
    if (typeof value === "string") return value;
    if (
      Array.isArray(value) &&
      value.every((part) => typeof part === "string")
    ) {
      return value.join(" ");
    }
  }
  return "";
}

export function commandTokens(command: string): string[] {
  return command
    .split(/\s+/)
    .filter((token) => token.length > 0 && !ENV_ASSIGN_RE.test(token));
}

function stripTokenQuotes(token: string): string {
  return token.replace(LEADING_QUOTE_RE, "").replace(TRAILING_QUOTE_RE, "");
}

function isPathToken(token: string): boolean {
  if (token.startsWith("-") || NUMBER_RE.test(token)) return false;
  if (!PATH_TOKEN_RE.test(token)) return false;
  return (
    token.includes("/") ||
    FILE_EXTENSION_RE.test(token) ||
    SENSITIVE_BASENAME_RE.test(token)
  );
}

function collectArgPaths(args: unknown): string[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const obj = args as Record<string, unknown>;
  const out: string[] = [];
  for (const key of PATH_KEYS) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) out.push(value);
  }
  return out;
}

function collectRawTargets(
  args: unknown,
  canonical: string,
  command: string,
): string[] {
  const found = collectArgPaths(args);
  for (const match of canonical.matchAll(PATCH_FILE_RE)) {
    if (match[1]) found.push(match[1]);
  }
  for (const raw of commandTokens(command).slice(1)) {
    const cleaned = stripTokenQuotes(raw);
    if (isPathToken(cleaned)) found.push(cleaned);
  }
  return found;
}

export function extractTargets(
  args: unknown,
  canonical: string,
  command: string,
  maxTargets = MAX_TARGETS,
): string[] {
  const seen = new Set<string>();
  const distinct: string[] = [];
  for (const path of collectRawTargets(args, canonical, command)) {
    const safe = sanitizeTarget(path).slice(0, TARGET_CHARS);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    distinct.push(safe);
    if (distinct.length >= maxTargets) break;
  }
  return distinct;
}

export interface FullCommandMetadata {
  head: string;
  sub: string;
  segments: number;
  verification_kinds: string[];
  gate_run: number;
  gate_bypass: number;
}

export function extractFullCommandMeta(command: string): FullCommandMetadata {
  const shape = commandShape(command);
  return {
    head: shape.head,
    sub: shape.sub,
    segments: shape.segments,
    verification_kinds: shape.verification_kinds,
    gate_run: shape.gate_run,
    gate_bypass: detectGateBypass(command, shape.head),
  };
}

export function scrubCommandPreview(
  command: string,
  maxChars = COMMAND_PREVIEW_CHARS,
): string {
  if (!command) return "";
  let cleaned = redactCoreSecrets(command, true);
  cleaned = redactHomePaths(cleaned);
  if (detectSecretKinds(cleaned, true).length > 0) {
    cleaned = redactOpaqueTokens(cleaned);
  }
  const capped = cleaned.slice(0, maxChars);
  if (detectSecretKinds(capped, false).length > 0) {
    return "[REDACTED_COMMAND]";
  }
  return capped;
}

function pickErrorLine(output: string): string {
  const lines = output
    .split("\n")
    .filter((line) => line.length > 0 && !OUTPUT_NOISE_RE.test(line));
  const exceptions = lines.filter((line) => EXCEPTION_LINE_RE.test(line));
  if (exceptions.length > 0) {
    return exceptions[exceptions.length - 1] ?? "";
  }
  const diagnostics = lines.filter((line) => DIAGNOSTIC_RE.test(line));
  const specific = diagnostics.filter((line) => !GENERIC_LINE_RE.test(line));
  if (specific.length > 0) return specific[0] ?? "";
  return diagnostics[0] ?? "";
}

function scrubSignatureLiterals(line: string): string {
  const isAssertion = ASSERTION_LINE_RE.test(line);
  const replaced = line.replace(
    QUOTED_LITERAL_RE,
    (full, g1?: string, g2?: string, g3?: string) => {
      const quote = full[0] ?? "'";
      const inner = g1 ?? g2 ?? g3 ?? "";
      if (!isAssertion && TRIVIAL_QUOTED_RE.test(inner)) return full;
      return `${quote}...${quote}`;
    },
  );
  return replaced.replace(OPAQUE_SIG_TOKEN_RE, "<token>");
}

export function normalizedFailureLine(output: string): string {
  let line = pickErrorLine(output);
  if (!DIAGNOSTIC_RE.test(line.slice(0, SIGNATURE_CHARS))) {
    const tail = DIAGNOSTIC_TAIL_RE.exec(line);
    line = tail?.[1] ?? "";
  }
  if (!line) return "";
  line = redactCoreSecrets(line, false);
  for (const re of STRUCTURED_TOKEN_RES) {
    line = line.replace(re, "<token>");
  }
  line = redactOpaqueTokens(line);
  line = scrubSignatureLiterals(line);
  line = redactEmails(line);
  line = redactHomePaths(line);
  return line.replace(DIGITS_RE, "N");
}

export function failureSignature(
  output: string,
  maxChars = SIGNATURE_CHARS,
): string {
  return normalizedFailureLine(output).slice(0, maxChars);
}

export function signatureHash(normalizedLine: string): string {
  return normalizedLine ? sha256Hex(normalizedLine).slice(0, 16) : "";
}

export function collectArgumentStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectArgumentStrings(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) {
      collectArgumentStrings(item, out);
    }
  }
}

export interface ExposureSummary {
  kinds: string[];
  surface: string;
  snippet: string;
}

export function detectArgumentExposures(
  args: unknown,
  canonical: string,
  surface = "tool_arguments",
): ExposureSummary | null {
  const parts: string[] = [];
  collectArgumentStrings(args, parts);
  const decodedText = parts.join("\n");
  const decodedKinds = decodedText ? detectExposureKinds(decodedText) : [];
  const canonicalKinds = detectExposureKinds(canonical);
  const merged = Array.from(new Set([...decodedKinds, ...canonicalKinds]));
  if (merged.length === 0) return null;
  const source = decodedKinds.length > 0 ? decodedText : canonical;
  return {
    kinds: merged,
    surface,
    snippet: buildExposureSnippet(source),
  };
}

export function detectTextExposures(
  text: string,
  surface: string,
): ExposureSummary | null {
  if (!text) return null;
  const kinds = detectExposureKinds(text);
  if (kinds.length === 0) return null;
  return {
    kinds,
    surface,
    snippet: buildExposureSnippet(text),
  };
}
