/**
 * Zero-dependency atomic file, backup, JSON, and dotenv editors for
 * `relay.mjs` and `gateway.mjs` installers.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

export const NEW_FILE_MODE = 0o600;
const DOTENV_ASSIGN_RE =
  /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.]*)(\s*=)(.*)$/;
const DOTENV_BARE_VAL = /^[A-Za-z0-9_./:@%+,=-]*$/;

export interface ManagedFileResult {
  path: string;
  action: "add" | "change" | "unchanged";
  backup: string | null;
  sha256?: string;
}

export interface WriteManagedOptions {
  target: string;
  content: string;
  mode: number;
  dryRun: boolean;
  backedUp?: Set<string>;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function utcStamp(now = new Date()): string {
  return (
    `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}` +
    `T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`
  );
}

export function backupFile(target: string): string {
  const base = `${target}.bak-${utcStamp()}`;
  let dest = base;
  let idx = 1;
  while (existsSync(dest)) {
    dest = `${base}.${idx}`;
    idx += 1;
  }
  copyFileSync(target, dest);
  try {
    chmodSync(dest, statSync(target).mode & 0o777);
  } catch {
    // preserve best-effort permissions on backup
  }
  return dest;
}

export function atomicWriteFile(
  target: string,
  content: string,
  mode: number,
): void {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function maybeBackup(
  target: string,
  hasCurrent: boolean,
  backedUp?: Set<string>,
): string | null {
  if (!hasCurrent) return null;
  const resolved = resolve(target);
  if (backedUp?.has(resolved)) return null;
  const dest = backupFile(target);
  backedUp?.add(resolved);
  return dest;
}

export function writeManagedFile(
  options: WriteManagedOptions,
): ManagedFileResult {
  const { target, content, mode, dryRun, backedUp } = options;
  const exists = existsSync(target);
  const current = exists ? readFileSync(target, "utf8") : null;
  const staleMode = exists && (statSync(target).mode & 0o777) !== mode;
  if (current === content && !staleMode) {
    return { path: target, action: "unchanged", backup: null };
  }
  const action = current === null ? "add" : "change";
  const backup = dryRun
    ? null
    : maybeBackup(target, current !== null, backedUp);
  if (!dryRun) atomicWriteFile(target, content, mode);
  const sha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex")
    .slice(0, 16);
  return { path: target, action, backup, sha256 };
}

function detectJsonIndent(text: string): string | number {
  for (const line of text.split("\n").slice(1)) {
    const trimmed = line.replace(/^[ \t]+/, "");
    if (trimmed.length > 0 && trimmed.length < line.length) {
      return line.slice(0, line.length - trimmed.length);
    }
  }
  return 2;
}

export function parseJsonObject(
  text: string | null,
  label: string,
): Record<string, unknown> {
  if (!text || !text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must hold a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function renderJsonLike(
  doc: Record<string, unknown>,
  before: string | null,
): string {
  const indent = before ? detectJsonIndent(before) : 2;
  const body = JSON.stringify(doc, null, indent);
  const needsNewline = !before || before.endsWith("\n");
  return needsNewline ? `${body}\n` : body;
}

function formatDotenvValue(value: string): string {
  if (DOTENV_BARE_VAL.test(value)) return value;
  return JSON.stringify(value);
}

export function updateDotenv(
  text: string,
  updates: Record<string, string>,
): string {
  const remaining = new Map(Object.entries(updates));
  const lines = text ? text.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const out = lines.map((line) => {
    const m = DOTENV_ASSIGN_RE.exec(line);
    if (!m?.[2]) return line;
    const key = m[2];
    if (!remaining.has(key)) return line;
    const val = formatDotenvValue(remaining.get(key)!);
    remaining.delete(key);
    return `${m[1] ?? ""}${key}=${val}`;
  });
  for (const [key, val] of remaining.entries()) {
    out.push(`${key}=${formatDotenvValue(val)}`);
  }
  return out.length > 0 ? `${out.join("\n")}\n` : "";
}
