/**
 * Format-preserving JSON, TOML, and dotenv configuration readers and writers,
 * plus timestamped backups and atomic file writes.
 * Exact TypeScript port of `src/agent_introspection/foundation/config_writers.py`.
 */

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  ConfigFileError,
  descendTable,
  detectNewline,
  isPlainObject,
  parseTomlDocument,
  splitLines,
  tablePath,
  tomlKey,
  tomlValue,
  withTableValues,
  type ConfigValues,
  type TableUpdate,
} from "./config-writers-shared";
import { removeTomlKeys, updateToml } from "./config-writers-toml";

export {
  ConfigFileError,
  removeTomlKeys,
  tomlKey,
  tomlValue,
  updateToml,
  type ConfigValues,
  type TableUpdate,
};

export const FORMATS = ["json", "toml", "dotenv"] as const;
export type ConfigFormat = (typeof FORMATS)[number];
export const NEW_FILE_MODE = 0o600;

const DOTENV_LINE_RE =
  /^(?<lead>\s*(?:export\s+)?)(?<key>[A-Za-z_][A-Za-z0-9_.]*)\s*=/;
const DOTENV_QUOTED_RE =
  /^(?<quote>["'])(?<inner>.*?)\k<quote>(?<comment>\s*(?:#.*)?)$/;
const DOTENV_COMMENT_RE = /\s+#/;
const DOTENV_BARE_RE = /^[A-Za-z0-9_./:@%+,=-]*$/;
const DOTENV_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  n: "\n",
};

function parseJsonDocument(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConfigFileError(`not valid JSON: ${message}`);
  }
  if (!isPlainObject(document)) {
    throw new ConfigFileError("the file must hold a JSON object");
  }
  return document;
}

function detectJsonIndent(text: string): string | null {
  for (const line of text.split("\n").slice(1)) {
    const content = line.replace(/^[ \t]+/, "");
    if (content && content.length < line.length) {
      return line.slice(0, line.length - content.length);
    }
  }
  const trimmed = text.trim();
  return trimmed && !trimmed.includes("\n") ? null : "  ";
}

function renderCompactJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => renderCompactJson(item)).join(", ")}]`;
  }
  if (isPlainObject(value)) {
    const pairs = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([k, item]) => `${JSON.stringify(k)}: ${renderCompactJson(item)}`);
    return `{${pairs.join(", ")}}`;
  }
  return JSON.stringify(value);
}

export function renderJson(
  document: Readonly<Record<string, unknown>>,
  like: string,
): string {
  const indent = detectJsonIndent(like);
  const rendered =
    indent === null
      ? renderCompactJson(document)
      : JSON.stringify(document, null, indent);
  return `${rendered}${like.endsWith("\n") || !like ? "\n" : ""}`;
}

export function updateJson(
  text: string,
  table: string | readonly string[],
  values: ConfigValues,
): string {
  const path = tablePath(table);
  const document = parseJsonDocument(text);
  descendTable(document, path, "JSON");
  return renderJson(withTableValues(document, path, values), text);
}

function parseDotenvParts(raw: string): readonly [string, string] {
  const text = raw.trim();
  const quoted = DOTENV_QUOTED_RE.exec(text);
  if (!quoted?.groups) {
    const found = DOTENV_COMMENT_RE.exec(text);
    const start = found ? found.index : text.length;
    return [text.slice(0, start), text.slice(start)];
  }
  const inner = quoted.groups["inner"] ?? "";
  const comment = quoted.groups["comment"] ?? "";
  if (quoted.groups["quote"] === "'") {
    return [inner, comment];
  }
  const unescaped = inner.replace(
    /\\(["\\n])/g,
    (_, ch: string) => DOTENV_ESCAPES[ch] ?? ch,
  );
  return [unescaped, comment];
}

function parseDotenvAssignments(
  text: string,
): Map<string, readonly [number, string]> {
  const assignments = new Map<string, readonly [number, string]>();
  const lines = splitLines(text);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const match = DOTENV_LINE_RE.exec(line);
    if (match?.groups?.["key"]) {
      const [val] = parseDotenvParts(line.slice(match[0].length));
      assignments.set(match.groups["key"], [index, val]);
    }
  }
  return assignments;
}

function formatDotenvValue(value: unknown): string {
  if (isPlainObject(value)) {
    throw new ConfigFileError("a dotenv value cannot be a table");
  }
  const text =
    typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  if (DOTENV_BARE_RE.test(text)) return text;
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n");
  return `"${escaped}"`;
}

export function updateDotenv(text: string, values: ConfigValues): string {
  const lines = splitLines(text);
  const newline = detectNewline(text);
  const assignments = parseDotenvAssignments(text);
  const added: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const existing = assignments.get(key);
    if (existing !== undefined) {
      const [index] = existing;
      const line = lines[index]!;
      const match = DOTENV_LINE_RE.exec(line)!;
      const lead = match.groups?.["lead"] ?? "";
      const body = line.replace(/\r?\n$/, "");
      let [, comment] = parseDotenvParts(body.slice(match[0].length));
      if (comment && !/^\s/.test(comment)) {
        comment = ` ${comment}`;
      }
      const ending = line.slice(body.length);
      lines[index] =
        `${lead}${key}=${formatDotenvValue(value)}${comment}${ending}`;
    } else {
      added.push(`${key}=${formatDotenvValue(value)}${newline}`);
    }
  }
  if (added.length > 0 && lines.length > 0) {
    const lastIdx = lines.length - 1;
    if (!lines[lastIdx]!.endsWith("\n")) {
      lines[lastIdx] += newline;
    }
  }
  return [...lines, ...added].join("");
}

export function readTable(
  text: string,
  fileFormat: string,
  table: string,
): Record<string, unknown> {
  if (fileFormat === "dotenv") {
    const out: Record<string, unknown> = {};
    for (const [key, [, value]] of parseDotenvAssignments(text)) {
      out[key] = value;
    }
    return out;
  }
  const document =
    fileFormat === "json" ? parseJsonDocument(text) : parseTomlDocument(text);
  return {
    ...descendTable(document, tablePath(table), fileFormat.toUpperCase()),
  };
}

export function updateTable(
  text: string,
  fileFormat: string,
  table: string,
  values: ConfigValues,
): TableUpdate {
  if (fileFormat === "dotenv") {
    return { text: updateDotenv(text, values), notes: [] };
  }
  if (fileFormat === "json") {
    return { text: updateJson(text, table, values), notes: [] };
  }
  return updateToml(text, table, values);
}

export const updateText = updateTable;

const pad2 = (n: number): string => String(n).padStart(2, "0");
const pad3 = (n: number): string => String(n).padStart(3, "0");

function formatBackupStamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}` +
    `${pad3(date.getUTCMilliseconds())}000Z`
  );
}

export function backupFile(path: string, now?: Date): string {
  const stamp = formatBackupStamp(now ?? new Date());
  const target = join(dirname(path), `${basename(path)}.bak-${stamp}`);
  copyFileSync(path, target);
  const st = statSync(path);
  chmodSync(target, st.mode & 0o777);
  utimesSync(target, st.atime, st.mtime);
  return target;
}

export const backup = backupFile;

export function atomicWrite(path: string, text: string, mode: number): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tempPath = join(
    dir,
    `.${basename(path)}.${randomBytes(6).toString("hex")}`,
  );
  let fd: number | undefined;
  try {
    fd = openSync(tempPath, "wx", mode);
    writeSync(fd, Buffer.from(text, "utf8"));
    closeSync(fd);
    fd = undefined;
    chmodSync(tempPath, mode);
    renameSync(tempPath, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(tempPath)) unlinkSync(tempPath);
  }
}

export interface WriteConfigUpdateOptions {
  readonly mode?: number;
  readonly createBackup?: boolean;
  readonly now?: Date;
}

export function writeConfigUpdate(
  path: string,
  text: string,
  options?: WriteConfigUpdateOptions,
): { readonly backupPath: string | null } {
  const exists = existsSync(path);
  const mode =
    options?.mode ?? (exists ? statSync(path).mode & 0o777 : NEW_FILE_MODE);
  const shouldBackup = options?.createBackup ?? true;
  const backupPath =
    exists && shouldBackup ? backupFile(path, options?.now) : null;
  atomicWrite(path, text, mode);
  return { backupPath };
}
