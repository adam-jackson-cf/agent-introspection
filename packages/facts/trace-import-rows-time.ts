/**
 * Harness aliases, nanosecond timestamp parsing/formatting, and scalar helpers
 * for local trace import.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_rows.py`.
 */

import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, extname } from "node:path";

import { sanitizeText } from "./trace-import-sanitize";

export const SUPPORTED_HARNESSES = [
  "claude-code",
  "codex",
  "oh-my-pi",
  "antigravity-cli",
] as const;

export type SupportedHarness = (typeof SUPPORTED_HARNESSES)[number];

export const HARNESS_ALIASES: Readonly<Record<string, SupportedHarness>> = {
  claude: "claude-code",
  cc: "claude-code",
  "claude-code": "claude-code",
  claude_code: "claude-code",
  codex: "codex",
  "codex-cli": "codex",
  codex_cli_rs: "codex",
  "codex-app-server": "codex",
  codex_exec: "codex",
  omp: "oh-my-pi",
  pi: "oh-my-pi",
  "oh-my-pi": "oh-my-pi",
  oh_my_pi: "oh-my-pi",
  agy: "antigravity-cli",
  antigravity: "antigravity-cli",
  "antigravity-cli": "antigravity-cli",
  antigravity_cli: "antigravity-cli",
};

export const NS_PER_SEC = 1_000_000_000n;
export const MIN_EPOCH_NS = 1_577_836_800_000_000_000n; // 2020-01-01T00:00:00Z
export const MAX_STEP_DURATION_NS = 600_000_000_000n; // 10 min cap

const HOST_CLEAN_RE = /[^A-Za-z0-9._-]+/g;
const SHORT_TOKEN_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const EFFORT_VALUES: ReadonlySet<string> = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
const EFFORT_SUFFIX_RE = /(?:[-_\s(]+)(low|medium|high|xhigh|max)(?:[)\s]*)$/i;
const NUMERIC_TS_RE = /^\d+(?:\.\d*)?$|^\.\d+$/;
const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:([Zz])|([+-])(\d{2}):?(\d{2})(?::(\d{2}))?)?$/;

export interface ParseOptions {
  readonly hostName: string;
  readonly sinceNs?: bigint | null | undefined;
  readonly untilNs?: bigint | null | undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function strOrEmpty(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return value === 0 ? "" : String(value);
  if (typeof value === "boolean") return value ? "True" : "";
  return "";
}

export function fileStem(filePath: string): string {
  return basename(filePath, extname(filePath));
}

export function normalizeHarnessName(raw: string): SupportedHarness {
  const resolved = HARNESS_ALIASES[raw.trim().toLowerCase()];
  if (resolved === undefined) {
    const known = SUPPORTED_HARNESSES.join(", ");
    throw new Error(
      `unsupported harness ${JSON.stringify(raw)}; expected one of: ${known}`,
    );
  }
  return resolved;
}

export function defaultHostName(override?: string | null): string {
  const raw = (override ?? "").trim() || (hostname().split(".")[0] ?? "");
  const cleaned = sanitizeText(raw, 64)
    .replace(HOST_CLEAN_RE, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "local-import";
}

function numericToNs(value: number): bigint | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  let scaled: number;
  if (value >= 1e17) scaled = value;
  else if (value >= 1e14) scaled = value * 1_000;
  else if (value >= 1e11) scaled = value * 1_000_000;
  else scaled = value * 1_000_000_000;
  const ns = BigInt(Math.trunc(scaled));
  return ns >= MIN_EPOCH_NS ? ns : null;
}

function tzOffsetSeconds(match: RegExpExecArray): number {
  if (!match[9]) return 0;
  const sign = match[9] === "-" ? -1 : 1;
  const oh = Number.parseInt(match[10] ?? "0", 10);
  const om = Number.parseInt(match[11] ?? "0", 10);
  const os = Number.parseInt(match[12] ?? "0", 10);
  return sign * (oh * 3600 + om * 60 + os);
}

function isValidCalendarUtc(
  year: number,
  month: number,
  day: number,
  ms: number,
): boolean {
  const check = new Date(ms);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function matchInt(match: RegExpExecArray, idx: number): number {
  return Number.parseInt(match[idx] ?? "0", 10);
}

function parseIsoParts(match: RegExpExecArray): bigint | null {
  const year = matchInt(match, 1);
  const month = matchInt(match, 2);
  const day = matchInt(match, 3);
  const hour = matchInt(match, 4);
  const minute = matchInt(match, 5);
  const second = matchInt(match, 6);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!isValidCalendarUtc(year, month, day, ms)) return null;
  const micros = Number.parseInt(
    (match[7] ?? "").slice(0, 6).padEnd(6, "0"),
    10,
  );
  const epochSec =
    BigInt(Math.floor(ms / 1000)) - BigInt(tzOffsetSeconds(match));
  const ns = epochSec * NS_PER_SEC + BigInt(micros) * 1_000n;
  return ns >= MIN_EPOCH_NS ? ns : null;
}

export function parseTimestampNs(value: unknown): bigint | null {
  if (typeof value === "boolean" || value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") return numericToNs(value);
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  if (NUMERIC_TS_RE.test(raw)) return numericToNs(Number.parseFloat(raw));
  const match = ISO_TS_RE.exec(raw);
  return match === null ? null : parseIsoParts(match);
}

function formatUtcParts(sec: bigint): string {
  const dt = new Date(Number(sec) * 1000);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  const h = String(dt.getUTCHours()).padStart(2, "0");
  const mi = String(dt.getUTCMinutes()).padStart(2, "0");
  const s = String(dt.getUTCSeconds()).padStart(2, "0");
  return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

export function formatTsNs(tsNs: bigint): string {
  const clamped = tsNs < 0n ? 0n : tsNs;
  const sec = clamped / NS_PER_SEC;
  const remNs = clamped % NS_PER_SEC;
  return `${formatUtcParts(sec)}.${remNs.toString().padStart(9, "0")}`;
}

export function formatTsUs(tsNs: bigint): string {
  const clamped = tsNs < 0n ? 0n : tsNs;
  const sec = clamped / NS_PER_SEC;
  const remUs = (clamped % NS_PER_SEC) / 1_000n;
  return `${formatUtcParts(sec)}.${remUs.toString().padStart(6, "0")}`;
}

export function tsInWindow(tsNs: bigint, options: ParseOptions): boolean {
  if (options.sinceNs != null && tsNs < options.sinceNs) return false;
  return !(options.untilNs != null && tsNs > options.untilNs);
}

export function shortToken(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.trim();
  if (!cleaned) return "";
  return SHORT_TOKEN_RE.test(cleaned) ? cleaned : fallback;
}

export function normalizeEffort(value: unknown): string {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().toLowerCase();
  if (EFFORT_VALUES.has(cleaned)) return cleaned;
  const match = EFFORT_SUFFIX_RE.exec(cleaned);
  return match?.[1] ? match[1].toLowerCase() : "";
}

export function nonNegFloat(value: unknown): number {
  if (typeof value === "boolean" || value === null || value === undefined) {
    return 0.0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.max(0.0, value) : 0.0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0.0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? Math.max(0.0, parsed) : 0.0;
  }
  return 0.0;
}

export function clampStepDurationNs(
  prevTsNs: bigint | null,
  endTsNs: bigint,
): bigint {
  if (prevTsNs === null || endTsNs <= prevTsNs) return 0n;
  const delta = endTsNs - prevTsNs;
  return delta > MAX_STEP_DURATION_NS ? MAX_STEP_DURATION_NS : delta;
}

export function safeSourceLabel(filePath: string): string {
  return sanitizeText(filePath, 240);
}

/** Stream-parse JSONL lines from a local file, counting malformed lines on `counter`. */
export function forEachJsonlRecord(
  filePath: string,
  counter: { malformed_lines: number },
  onRecord: (rec: Record<string, unknown>) => void,
): void {
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const stripped = rawLine.trim();
    if (!stripped) continue;
    let decoded: unknown;
    try {
      decoded = JSON.parse(stripped);
    } catch {
      counter.malformed_lines += 1;
      continue;
    }
    const rec = asRecord(decoded);
    if (rec === null) {
      counter.malformed_lines += 1;
      continue;
    }
    onRecord(rec);
  }
}
