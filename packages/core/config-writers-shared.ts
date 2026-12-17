/**
 * Shared types, table-traversal, deep-equality, and TOML scalar serialization
 * helpers for `packages/core/config-writers.ts`.
 */

import { parseToml, TomlParseError } from "./toml";

export type ConfigValues = Readonly<Record<string, unknown>>;

export class ConfigFileError extends Error {
  override readonly name: string = "ConfigFileError";
}

export interface TableUpdate {
  readonly text: string;
  readonly notes: readonly string[];
}

const BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;
const STRING_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\b": "\\b",
  "\t": "\\t",
  "\n": "\\n",
  "\f": "\\f",
  "\r": "\\r",
};

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

export function cloneValue<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneValue(v);
    }
    return out as T;
  }
  return value;
}

export function tablePath(table: string | readonly string[]): string[] {
  if (Array.isArray(table)) return [...table];
  return table ? (table as string).split(".") : [];
}

export function descendTable(
  document: Readonly<Record<string, unknown>>,
  path: readonly string[],
  where: string,
): Record<string, unknown> {
  let node: unknown = document;
  for (let depth = 0; depth < path.length; depth += 1) {
    const part = path[depth]!;
    const current = node as Record<string, unknown>;
    node = Object.hasOwn(current, part) ? current[part] : {};
    if (!isPlainObject(node)) {
      throw new ConfigFileError(
        `${where}: ${path.slice(0, depth + 1).join(".")} is not a table`,
      );
    }
  }
  return node as Record<string, unknown>;
}

export function withTableValues(
  document: Readonly<Record<string, unknown>>,
  path: readonly string[],
  values: ConfigValues,
): Record<string, unknown> {
  const updated = cloneValue({ ...document });
  let node = updated;
  for (const part of path) {
    if (!Object.hasOwn(node, part)) {
      node[part] = {};
    }
    node = node[part] as Record<string, unknown>;
  }
  for (const [k, v] of Object.entries(values)) {
    node[k] = cloneValue(v);
  }
  return updated;
}

export function splitLines(text: string): string[] {
  const parts = text.split("\n");
  const lines = parts.slice(0, -1).map((part) => `${part}\n`);
  const last = parts[parts.length - 1];
  if (last) lines.push(last);
  return lines;
}

export function detectNewline(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function parseTomlDocument(text: string): Record<string, unknown> {
  try {
    return parseToml(text);
  } catch (error) {
    const message =
      error instanceof TomlParseError ? error.message : String(error);
    throw new ConfigFileError(`not valid TOML: ${message}`);
  }
}

function escapeTomlString(value: string): string {
  let out = '"';
  for (const char of value) {
    const mapped = STRING_ESCAPES[char];
    if (mapped !== undefined) {
      out += mapped;
    } else {
      const code = char.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        out += `\\u${code.toString(16).padStart(4, "0")}`;
      } else {
        out += char;
      }
    }
  }
  return `${out}"`;
}

function formatTomlNumber(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  return String(value);
}

export function tomlKey(key: string): string {
  return BARE_KEY_RE.test(key) ? key : escapeTomlString(key);
}

export function tomlValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return formatTomlNumber(value);
  if (typeof value === "string") return escapeTomlString(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return `[${value.map((item) => tomlValue(item)).join(", ")}]`;
  }
  if (isPlainObject(value)) {
    const items = Object.entries(value).map(
      ([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`,
    );
    return items.length > 0 ? `{ ${items.join(", ")} }` : "{}";
  }
  const kind = value === null ? "null" : typeof value;
  throw new ConfigFileError(`cannot write a ${kind} as TOML`);
}

function arraysEqual(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!deepEqual(a[i], b[i])) return false;
  }
  return true;
}

function objectsEqual(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
  }
  return true;
}

function deepEqualObjects(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) return arraysEqual(a, b);
  if (isPlainObject(a) && isPlainObject(b)) return objectsEqual(a, b);
  return false;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  return deepEqualObjects(a, b);
}
