/**
 * Draft profile TOML serializer and safe target validation/atomic writer.
 */

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { atomicWrite } from "../core/config-writers";
import { redactHomePaths } from "../core/redact";
import { DRAFT_TO_COMPLETE, ProducerError } from "./producers-sql";
import { resolveProfileAssetDir } from "./profiles-assets";
import { isRecord } from "./profiles-paths";

const BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;
const DRAFT_HEADER = [
  "Draft harness profile written by `agent-introspection producers profile`.",
  "Every capability status is a guess from span, event, and attribute key names;",
  "no attribute value was read. Check each claim, fill the fields marked",
  "`complete:`, then preview it with `agent-introspection harness impact <this file>`.",
] as const;

function tomlString(text: string): string {
  return JSON.stringify(text).replaceAll("\x7f", "\\u007f");
}

function tomlKey(key: string): string {
  return BARE_KEY_RE.test(key) ? key : tomlString(key);
}

export function tomlValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new ProducerError("cannot write a float as TOML");
    }
    return String(value);
  }
  if (typeof value === "string") return tomlString(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => tomlValue(item)).join(", ")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).map(
      ([k, item]) => `${tomlKey(k)} = ${tomlValue(item)}`,
    );
    return entries.length > 0 ? `{ ${entries.join(", ")} }` : "{}";
  }
  throw new ProducerError(`cannot write a ${typeof value} as TOML`);
}

export function renderDraft(draft: Readonly<Record<string, unknown>>): string {
  const lines = DRAFT_HEADER.map((line) => `# ${line}`);
  const tables: (readonly [string, Record<string, unknown>])[] = [];
  for (const [key, value] of Object.entries(draft)) {
    if (isRecord(value)) {
      tables.push([key, value]);
    } else {
      const note = DRAFT_TO_COMPLETE[key];
      const comment = note ? `  # complete: ${note}` : "";
      lines.push(`${tomlKey(key)} = ${tomlValue(value)}${comment}`);
    }
  }
  for (const [key, table] of tables) {
    lines.push("", `[${tomlKey(key)}]`);
    for (const [name, item] of Object.entries(table)) {
      lines.push(`${tomlKey(name)} = ${tomlValue(item)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function resolveWithSymlinks(rawPath: string): string {
  const expanded =
    rawPath === "~"
      ? homedir()
      : rawPath.startsWith("~/")
        ? join(homedir(), rawPath.slice(2))
        : rawPath;
  const abs = resolve(expanded);
  const tail: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(cursor.slice(parent.length).replace(/^\/+/, ""));
    cursor = parent;
  }
  const base = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tail.length > 0 ? join(base, ...tail) : base;
}

export function draftTarget(
  targetPath: string,
  options: { readonly force?: boolean } = {},
): string {
  const target = resolveWithSymlinks(targetPath);
  const bundled = realpathSync(resolveProfileAssetDir());
  if (target === bundled || target.startsWith(`${bundled}${sep}`)) {
    const shown = redactHomePaths(bundled);
    throw new ProducerError(
      `refusing to write inside the bundled profiles (${shown});` +
        " write the draft elsewhere and review it first",
    );
  }
  if (existsSync(target) && statSync(target).isDirectory()) {
    throw new ProducerError(`${targetPath} is a directory`);
  }
  if (existsSync(target) && !options.force) {
    throw new ProducerError(
      `${targetPath} exists; pass --force to overwrite it`,
    );
  }
  const parent = dirname(target);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new ProducerError(`${parent} is not a directory`);
  }
  return target;
}

export function writeDraft(
  draft: Readonly<Record<string, unknown>>,
  targetPath: string,
  options: { readonly force?: boolean } = {},
): string {
  const target = draftTarget(targetPath, options);
  atomicWrite(target, renderDraft(draft), 0o644);
  return target;
}
