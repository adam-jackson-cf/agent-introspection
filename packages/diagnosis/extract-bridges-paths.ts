/**
 * Stage 1 extract ISO-8601 time-bound validation and repo-relative path normalization.
 *
 * Parity port of time/path helpers in `src/agent_introspection/diagnosis/extract_bridges.py`.
 */

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import {
  compareCodePoints,
  formatTimestampUtc,
  parseTimestampUtc,
} from "./fault-linkage-time";

const HOME_PREFIX_RE =
  /^(?:\/private)?\/(?:Users|home)\/[^/]+(?=\/|$)|^\/root(?=\/|$)/;
const DRIVE_PATH_RE = /^[A-Za-z]:\//;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type RawRecord = Readonly<Record<string, unknown>>;

export function toPosixPath(p: string): string {
  return p.replaceAll("\\", "/");
}

export function resolveRealPath(p: string): string {
  const abs = resolvePath(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function validateIsoTimestamp(
  value: string,
  fieldName = "until",
): number {
  if (typeof value !== "string" || !value.trim()) {
    throw new RangeError(`${fieldName} must be a non-empty ISO-8601 timestamp`);
  }
  try {
    return parseTimestampUtc(value);
  } catch (err) {
    const msg = `${fieldName} must be a valid ISO-8601 timestamp: ${JSON.stringify(value)}`;
    throw new RangeError(msg, { cause: err });
  }
}

function validateCalendarDate(
  text: string,
  value: string,
  fieldName: string,
): void {
  const match = DATE_ONLY_RE.exec(text);
  if (match === null) return;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new RangeError(
      `${fieldName} must be a valid ISO-8601 timestamp: ${JSON.stringify(value)}`,
    );
  }
}

export function canonicalizeIsoBound(
  value: string,
  options: { readonly endOfDay?: boolean; readonly fieldName?: string } = {},
): string {
  const endOfDay = options.endOfDay ?? false;
  const fieldName = options.fieldName ?? "timestamp";
  if (typeof value !== "string" || !value.trim()) {
    throw new RangeError(`${fieldName} must be a non-empty ISO-8601 timestamp`);
  }
  const text = value.trim();
  if (DATE_ONLY_RE.test(text)) {
    validateCalendarDate(text, value, fieldName);
    const suffix = endOfDay ? "T23:59:59Z" : "T00:00:00Z";
    return `${text}${suffix}`;
  }
  const epoch = validateIsoTimestamp(text, fieldName);
  return formatTimestampUtc(epoch);
}

export function resolveTimeBounds(
  since: string | null | undefined,
  until: string | null | undefined,
): readonly [string | null, string | null] {
  const canonSince =
    since !== null && since !== undefined
      ? canonicalizeIsoBound(since, { endOfDay: false, fieldName: "since" })
      : null;
  const canonUntil =
    until !== null && until !== undefined
      ? canonicalizeIsoBound(until, { endOfDay: true, fieldName: "until" })
      : null;
  if (
    canonSince !== null &&
    canonUntil !== null &&
    parseTimestampUtc(canonSince) > parseTimestampUtc(canonUntil)
  ) {
    throw new RangeError(
      `since (${canonSince}) must be less than or equal to until (${canonUntil})`,
    );
  }
  return [canonSince, canonUntil];
}

export function resolveObservationCutoff(
  until: string | null | undefined,
  options: { readonly nowEpoch?: number | null | undefined } = {},
): string {
  if (until !== null && until !== undefined) {
    return canonicalizeIsoBound(until, { endOfDay: true, fieldName: "until" });
  }
  const epoch =
    options.nowEpoch !== null && options.nowEpoch !== undefined
      ? options.nowEpoch
      : Date.now() / 1000;
  return formatTimestampUtc(epoch);
}

function collapsePosixSegments(
  rawPath: string,
  allowRootClamp: boolean,
): string | null {
  const stack: string[] = [];
  for (const part of rawPath.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      else if (!allowRootClamp) return null;
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

function isFileSafe(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirSafe(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readGitPointer(
  filePath: string,
  base: string,
  prefix = "",
): string | null {
  if (!isFileSafe(filePath)) return null;
  const text = readFileSync(filePath, "utf8").trim();
  if (!text.startsWith(prefix)) return null;
  const target = text.slice(prefix.length).trim();
  return target ? resolveRealPath(join(base, target)) : null;
}

function gitCommonDir(repo: string): string | null {
  const dotGit = join(repo, ".git");
  if (isDirSafe(dotGit)) return dotGit;
  const gitdir = readGitPointer(dotGit, repo, "gitdir:");
  if (gitdir === null) return null;
  return readGitPointer(join(gitdir, "commondir"), gitdir) ?? gitdir;
}

function parentDir(p: string): string {
  return resolvePath(p, "..");
}

function gitWorktreeRoots(repo: string): string[] {
  const common = gitCommonDir(repo);
  if (common === null) return [];
  const roots: string[] = [];
  if (toPosixPath(common).endsWith("/.git")) {
    roots.push(parentDir(common));
  }
  const worktreesDir = join(common, "worktrees");
  if (isDirSafe(worktreesDir)) {
    const entries = [...readdirSync(worktreesDir)].sort(compareCodePoints);
    for (const name of entries) {
      const entryPath = join(worktreesDir, name);
      const linkedGit = readGitPointer(join(entryPath, "gitdir"), entryPath);
      if (linkedGit !== null) {
        roots.push(parentDir(linkedGit));
      }
    }
  }
  return roots;
}

function addBaseCandidates(candidates: string[], base: string): void {
  const posix = toPosixPath(base).replace(/\/+$/, "");
  if (!posix) return;
  candidates.push(posix);
  if (posix.startsWith("/private/var/") || posix.startsWith("/private/tmp/")) {
    candidates.push(posix.slice("/private".length));
  }
}

export function repoPathPrefixes(
  resolvedRepo: string,
  rawRepo: string,
  options: { readonly homeDir?: string | null | undefined } = {},
): readonly string[] {
  const candidates: string[] = [];
  const bases = [resolvedRepo, rawRepo, ...gitWorktreeRoots(resolvedRepo)];
  for (const base of bases) {
    addBaseCandidates(candidates, base);
  }
  const resolvedHome = resolveRealPath(options.homeDir ?? homedir());
  const homePosix = toPosixPath(resolvedHome).replace(/\/+$/, "");
  const initial = candidates.slice();
  for (const posix of initial) {
    if (homePosix && posix.startsWith(`${homePosix}/`)) {
      candidates.push(`~/${posix.slice(homePosix.length + 1)}`);
    }
    const shortened = posix.replace(HOME_PREFIX_RE, "~");
    if (shortened.startsWith("~/")) {
      candidates.push(shortened);
    }
  }
  const deduped = Array.from(new Set(candidates));
  return [...deduped].sort((a, b) => b.length - a.length);
}

function matchPrefixedPath(
  norm: string,
  prefixes: readonly string[],
): string | null {
  for (const prefix of prefixes) {
    if (norm.startsWith(`${prefix}/`)) {
      return norm.slice(prefix.length + 1);
    }
  }
  return null;
}

export function toRepoRelativePath(
  raw: string,
  prefixes: readonly string[],
): string | null {
  const cleaned = raw.trim().replaceAll("\\", "/");
  if (!cleaned || cleaned === "~" || DRIVE_PATH_RE.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith("~")) {
    if (!cleaned.startsWith("~/")) return null;
    const collapsed = collapsePosixSegments(cleaned.slice(2), false);
    return collapsed ? matchPrefixedPath(`~/${collapsed}`, prefixes) : null;
  }
  if (cleaned.startsWith("/")) {
    const collapsed = collapsePosixSegments(cleaned, true);
    return collapsed ? matchPrefixedPath(`/${collapsed}`, prefixes) : null;
  }
  return collapsePosixSegments(cleaned, false) || null;
}

function normalizeWindowRow(
  row: RawRecord,
  prefixes: readonly string[],
): Record<string, unknown> | null {
  const rawFiles = row["edited_files"];
  if (!Array.isArray(rawFiles)) return null;
  const files: string[] = [];
  for (const item of rawFiles) {
    if (!item) continue;
    const rel = toRepoRelativePath(String(item), prefixes);
    if (rel !== null) files.push(rel);
  }
  return files.length > 0
    ? { ...row, edited_files: Array.from(new Set(files)) }
    : null;
}

export function normalizeExtractTelemetry(
  sessionWindows: readonly RawRecord[],
  telemetryEvents: readonly RawRecord[],
  prefixes: readonly string[],
): readonly [Record<string, unknown>[], Record<string, unknown>[]] {
  const normWindows: Record<string, unknown>[] = [];
  for (const row of sessionWindows) {
    const normalized = normalizeWindowRow(row, prefixes);
    if (normalized !== null) normWindows.push(normalized);
  }
  const normEvents: Record<string, unknown>[] = [];
  for (const event of telemetryEvents) {
    const rawPath = event["file_path"];
    const rel = toRepoRelativePath(
      rawPath === null || rawPath === undefined ? "" : String(rawPath),
      prefixes,
    );
    if (rel !== null) normEvents.push({ ...event, file_path: rel });
  }
  return [normWindows, normEvents];
}
