/**
 * Shared P5-safe metadata sanitization, path expansion, and time-window helpers
 * for Diagnosis v2 external bridges (`packages/diagnosis/bridges*.ts`).
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  normalizePath,
  normalizeRepoKeyFallback,
} from "../facts/project-buckets";
import {
  compareCodePoints,
  formatTimestampUtc,
  parseTimestampUtc,
  roundHalfEven,
  type TimestampInput,
} from "./fault-linkage-time";

export type CommandRunner = (command: readonly string[]) => string;

export type EpochBounds = readonly [number | null, number | null];

export type BridgeSourceStatus = "ok" | "partial" | "missing";

export interface TimeWindowOptions {
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
}

export interface ByteDistribution {
  readonly count: number;
  readonly total_bytes: number;
  readonly min_bytes: number;
  readonly p50_bytes: number;
  readonly p95_bytes: number;
  readonly max_bytes: number;
}

export interface SanitizeOptions {
  readonly defaultValue?: string;
  readonly lower?: boolean;
}

export const MAX_META_LEN = 128;
export const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const DATE_STEM_RE = /^\d{4}-\d{2}-\d{2}$/;
export const HOME_PATH_RE =
  /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/;
export const SECRET_TOKEN_RE =
  /(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|Bearer\s+\S+|-----BEGIN\s+[A-Z ]+-----)/;

const TRUTHY_STRINGS: ReadonlySet<string> = new Set(["1", "true", "yes", "y"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPrimitiveMetadata(value: unknown): boolean {
  return value !== null && value !== undefined && typeof value !== "object";
}

function containsRedactedPattern(text: string): boolean {
  return SECRET_TOKEN_RE.test(text) || HOME_PATH_RE.test(text);
}

function looksLikePath(text: string): boolean {
  return text.includes("/") || text.includes("\\") || HOME_PATH_RE.test(text);
}

export function sanitizeMetaStr(
  value: unknown,
  options: SanitizeOptions = {},
): string {
  const defaultValue = options.defaultValue ?? "";
  if (!isPrimitiveMetadata(value)) return defaultValue;
  const raw = String(value).replaceAll("\r", " ").replaceAll("\n", " ").trim();
  if (!raw) return defaultValue;
  if (containsRedactedPattern(raw)) return "[redacted]";
  const capped = raw.slice(0, MAX_META_LEN);
  return options.lower ? capped.toLowerCase() : capped;
}

export function coerceOptionalFloat(value: unknown): number | null {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    value === ""
  ) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? roundHalfEven(value, 4) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? roundHalfEven(parsed, 4) : null;
  }
  return null;
}

export function coerceBridgeBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Boolean(value);
  if (typeof value === "string") {
    return TRUTHY_STRINGS.has(value.trim().toLowerCase());
  }
  return false;
}

function parseOptionalTs(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !value.trim()) return null;
  return parseTimestampUtc(value);
}

export function parseEpochBounds(
  since?: string | null,
  until?: string | null,
): EpochBounds {
  return [parseOptionalTs(since), parseOptionalTs(until)];
}

export function withinBounds(epoch: number, bounds: EpochBounds): boolean {
  const [sinceEpoch, untilEpoch] = bounds;
  return (
    (sinceEpoch === null || epoch >= sinceEpoch) &&
    (untilEpoch === null || epoch <= untilEpoch)
  );
}

export function extractTsEpoch(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  fallbackIso?: string | null,
): readonly [number, string] | null {
  for (const key of keys) {
    const raw = record[key];
    if (raw === null || raw === undefined || raw === "") continue;
    try {
      const epoch = parseTimestampUtc(raw as TimestampInput);
      return [epoch, formatTimestampUtc(epoch)];
    } catch {
      continue;
    }
  }
  if (fallbackIso !== null && fallbackIso !== undefined) {
    try {
      const epoch = parseTimestampUtc(fallbackIso);
      return [epoch, formatTimestampUtc(epoch)];
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeBucket(raw: unknown): string {
  if (!isPrimitiveMetadata(raw)) return "unattributed";
  const text = String(raw).trim();
  if (!text || SECRET_TOKEN_RE.test(text)) return "unattributed";
  const isPath = looksLikePath(text);
  const matched = isPath ? normalizePath(text) : normalizeRepoKeyFallback(text);
  if (matched !== null) {
    const candidate = matched[0];
    if (looksLikePath(candidate)) return "unattributed";
    return sanitizeMetaStr(candidate, { defaultValue: "unattributed" });
  }
  return isPath
    ? "unattributed"
    : sanitizeMetaStr(text, { defaultValue: "unattributed" });
}

export function firstPresent(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): unknown {
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      const val = record[key];
      if (val !== null && val !== undefined && val !== "") return val;
    }
  }
  return null;
}

export function fileStem(filePath: string): string {
  const base = basename(filePath);
  const ext = extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

export function walkFilesRecursive(dirPath: string): string[] {
  const results: string[] = [];
  const stack: string[] = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  return [...results].sort(compareCodePoints);
}

export function expandSourcePaths(
  paths: readonly string[],
  suffixes: ReadonlySet<string>,
): { readonly found: string[]; readonly missing: number } {
  const found: string[] = [];
  let missing = 0;
  for (const inputPath of paths) {
    if (!existsSync(inputPath)) {
      missing += 1;
      continue;
    }
    const stat = statSync(inputPath);
    if (stat.isDirectory()) {
      const matched = walkFilesRecursive(inputPath).filter((child) =>
        suffixes.has(extname(child).toLowerCase()),
      );
      if (matched.length === 0) missing += 1;
      else found.push(...matched);
    } else if (stat.isFile()) {
      found.push(inputPath);
    } else {
      missing += 1;
    }
  }
  return { found, missing };
}

export function sourceStatus(
  found: number,
  missing: number,
): BridgeSourceStatus {
  if (found === 0) return "missing";
  if (missing > 0) return "partial";
  return "ok";
}

export function incrementCounter(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function sortedCounterRecord(
  counts: ReadonlyMap<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  const keys = [...counts.keys()].sort(compareCodePoints);
  for (const key of keys) {
    out[key] = counts.get(key)!;
  }
  return out;
}
