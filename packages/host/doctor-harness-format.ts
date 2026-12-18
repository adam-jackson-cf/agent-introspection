/**
 * Path, URL, value, age, and CLI command formatting helpers for doctor checks.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { defaultConfigPath } from "../core/config";
import { compareCodePoints, isPlainRecord } from "./doctor-harness-types";
import { shownPath } from "./runtime-constants";
import { expandHomePath, shlexQuote } from "./telemetry-install-types";

const SHOWN_CHARACTERS = 60;
const URL_SPLIT_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/;

export { shownPath };

/** Resolve symlinks on the longest existing prefix, matching Python `Path.resolve(strict=False)`. */
export function resolveStrictFalse(targetPath: string): string {
  let current = resolve(targetPath);
  const tail: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(current.slice(parent.length).replace(/^[/\\]+/, ""));
    current = parent;
  }
  let base = current;
  try {
    base = realpathSync(current);
  } catch {
    base = current;
  }
  return tail.length > 0 ? join(base, ...tail) : base;
}

export function shellPath(targetPath: string, home: string): string {
  const rel = relative(home, targetPath);
  if (rel === "") return "~/'.'";
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    const posix = rel.split(sep).join("/");
    return `~/${shlexQuote(posix)}`;
  }
  return shlexQuote(targetPath);
}

function parsePortSuffix(rest: string): string {
  if (!rest.startsWith(":")) return "";
  const digits = rest.slice(1);
  if (!/^\d+$/.test(digits)) return "";
  const num = Number.parseInt(digits, 10);
  return num >= 0 && num <= 65535 ? `:${num}` : "";
}

function parseAuthority(authority: string): {
  readonly host: string;
  readonly port: string;
} | null {
  const atIndex = authority.lastIndexOf("@");
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (!hostPort) return null;
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]");
    if (closeIdx <= 1) return null;
    const rawHost = hostPort.slice(1, closeIdx).toLowerCase();
    return {
      host: `[${rawHost}]`,
      port: parsePortSuffix(hostPort.slice(closeIdx + 1)),
    };
  }
  const colonIdx = hostPort.lastIndexOf(":");
  const rawHost = colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
  if (!rawHost) return null;
  const formattedHost = rawHost.includes(":")
    ? `[${rawHost.toLowerCase()}]`
    : rawHost.toLowerCase();
  const rest = colonIdx >= 0 ? hostPort.slice(colonIdx) : "";
  return { host: formattedHost, port: parsePortSuffix(rest) };
}

/** Display a URL without credentials/query or truncate long opaque text. */
export function shownText(text: string): string {
  const match = URL_SPLIT_RE.exec(text);
  if (match) {
    const scheme = match[1]!.toLowerCase();
    const authority = parseAuthority(match[2]!);
    if (authority !== null) {
      return `${scheme}://${authority.host}${authority.port}${match[3]!}`;
    }
  }
  if (text.length <= SHOWN_CHARACTERS) return text;
  return `${text.slice(0, SHOWN_CHARACTERS - 3)}...`;
}

function pythonStringRepr(text: string): string {
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  if (escaped.includes("'") && !escaped.includes('"')) {
    return `"${escaped}"`;
  }
  return `'${escaped.replaceAll("'", "\\'")}'`;
}

function shownTable(table: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(table);
  if (entries.length === 1) {
    const [kind, options] = entries[0]!;
    if (isPlainRecord(options) && typeof options["endpoint"] === "string") {
      return `${kind} ${shownText(options["endpoint"])}`;
    }
  }
  const sortedKeys = Object.keys(table).sort(compareCodePoints);
  return `a table of ${sortedKeys.join(", ")}`;
}

export function shownValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : "float";
  }
  if (typeof value === "string") return pythonStringRepr(shownText(value));
  if (isPlainRecord(value)) return shownTable(value);
  if (Array.isArray(value)) return "list";
  if (value === null) return "NoneType";
  return typeof value;
}

export function age(seconds: number): string {
  const minutes = Math.floor(Math.max(seconds, 0) / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

export function pointedConfig(configPath?: string | null): string | null {
  if (configPath == null) return null;
  const selected = resolveStrictFalse(expandHomePath(configPath));
  const defaultResolved = resolveStrictFalse(defaultConfigPath());
  return selected === defaultResolved ? null : selected;
}

export function cliCommand(
  subcommand: string,
  configPath?: string | null,
): string {
  const selected = pointedConfig(configPath);
  const prefix = selected
    ? `agent-introspection --config ${shlexQuote(selected)}`
    : "agent-introspection";
  return `${prefix} ${subcommand}`;
}
