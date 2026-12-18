/**
 * Core types, path expansion, glob resolution, and template rendering for
 * harness profiles.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, parse as parsePath } from "node:path";
import { DEFAULT_OTLP_ENDPOINT } from "../core/config";
import type { CapabilityClaim, CapabilityProfile } from "../facts/capabilities";

export const TEMPLATES = [
  "otlp_endpoint",
  "otlp_protocol",
  "service_name",
] as const;

export const OTLP_HTTP_PROTOCOL = "http/protobuf";

export const TEMPLATE_RE = /\{(\w+)\}/g;
const PATH_VAR_RE = /\$(?:\{(\w+)\}|(\w+))/g;
const GLOB_META_RE = /[*?[\]]/;

export type SettingValue =
  string | boolean | number | { readonly [key: string]: SettingValue };

export class ProfileError extends Error {
  override readonly name = "ProfileError";
}

export interface ConfigFile {
  readonly id: string;
  readonly paths: readonly string[];
  readonly format: string;
  readonly table: string;
  readonly roots: string;
  readonly homeGlobs: readonly string[];
}

export interface Setting {
  readonly file: string;
  readonly key: string;
  readonly value: SettingValue;
  readonly group: string;
  readonly purpose: string;
  render(context: Readonly<Record<string, string>>): SettingValue;
}

export interface Profile extends CapabilityProfile {
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly registryKeys: readonly string[];
  readonly serviceNames: readonly string[];
  readonly binary: string;
  readonly versionArgs: readonly string[];
  readonly verifiedVersions: readonly string[];
  readonly hookAdapter: string;
  readonly capabilities: Readonly<Record<string, CapabilityClaim>>;
  readonly exporter: string;
  readonly sources: readonly string[];
  readonly configFiles: readonly ConfigFile[];
  readonly settings: readonly Setting[];
  readonly capabilityOverrides: Readonly<
    Record<string, Readonly<Record<string, CapabilityClaim>>>
  >;
  readonly aliases: readonly string[];
  claims(registryKey?: string): Record<string, CapabilityClaim>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isDir(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function expandConfigPath(
  raw: string,
  environ: Readonly<Record<string, string | undefined>>,
  home: string,
): string | null {
  for (const match of raw.matchAll(PATH_VAR_RE)) {
    const name = match[1] ?? match[2] ?? "";
    if (!environ[name]) return null;
  }
  const text = raw.replace(
    PATH_VAR_RE,
    (_full, braced?: string, bare?: string) => {
      const name = braced ?? bare ?? "";
      return environ[name] ?? "";
    },
  );
  if (raw === "~" || raw.startsWith("~/")) {
    return text.length <= 2 ? home : join(home, text.slice(2));
  }
  return text;
}

function globSegmentToRegex(segment: string): RegExp {
  let out = "^";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else if ("\\^$+()|{}".includes(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return new RegExp(`${out}$`);
}

function joinBase(base: string, segment: string): string {
  return base === "" ? segment : join(base, segment);
}

function matchGlobDir(
  base: string,
  re: RegExp,
  allowDot: boolean,
  out: string[],
): void {
  const dir = base || ".";
  if (!isDir(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (!allowDot && entry.startsWith(".")) continue;
    if (re.test(entry)) out.push(joinBase(base, entry));
  }
}

function stepGlob(bases: readonly string[], segment: string): string[] {
  const next: string[] = [];
  if (!GLOB_META_RE.test(segment)) {
    for (const base of bases) {
      const candidate = joinBase(base, segment);
      if (existsSync(candidate)) next.push(candidate);
    }
    return next;
  }
  const re = globSegmentToRegex(segment);
  const allowDot = segment.startsWith(".");
  for (const base of bases) matchGlobDir(base, re, allowDot, next);
  return next;
}

function expandGlobPattern(pattern: string): string[] {
  const parsed = parsePath(pattern);
  const root = isAbsolute(pattern) ? parsed.root : "";
  const rest = isAbsolute(pattern) ? pattern.slice(root.length) : pattern;
  const segments = rest.split("/").filter((seg) => seg.length > 0);
  let bases = [root];
  for (const segment of segments) {
    bases = stepGlob(bases, segment);
    if (bases.length === 0) break;
  }
  return bases;
}

function globHomes(configFile: ConfigFile, home: string): string[] {
  const firstPath = configFile.paths[0];
  if (!firstPath || configFile.homeGlobs.length === 0) return [];
  const fileName = basename(firstPath);
  const dirs = new Set<string>();
  for (const raw of configFile.homeGlobs) {
    const pattern = raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
    for (const matched of expandGlobPattern(pattern)) {
      if (isDir(matched)) dirs.add(matched);
    }
  }
  return Array.from(dirs)
    .sort(compareCodePoints)
    .map((dir) => join(dir, fileName));
}

export function configPaths(
  configFile: ConfigFile,
  environ: Readonly<Record<string, string | undefined>>,
  home: string,
  extras: readonly string[] = [],
): string[] {
  const candidates: (readonly [string, string])[] = [];
  for (const raw of configFile.paths) {
    const expanded = expandConfigPath(raw, environ, home);
    if (expanded !== null) candidates.push([raw, expanded]);
  }
  const first = candidates.length > 0 ? [candidates[0]![1]] : [];
  if (configFile.roots === "first") {
    return extras.length > 0 ? [...extras] : first;
  }
  const chosen = candidates
    .filter(([raw, target]) => {
      PATH_VAR_RE.lastIndex = 0;
      return PATH_VAR_RE.test(raw) || isDir(parsePath(target).dir);
    })
    .map(([, target]) => target);
  const base = chosen.length > 0 ? chosen : extras.length > 0 ? [] : first;
  return [...base, ...globHomes(configFile, home), ...extras];
}

export const resolveConfigPaths = configPaths;

export function renderValue(
  value: SettingValue,
  context: Readonly<Record<string, string>>,
): SettingValue {
  if (isRecord(value)) {
    const out: Record<string, SettingValue> = {};
    for (const [k, item] of Object.entries(value)) {
      out[k] = renderValue(item, context);
    }
    return out;
  }
  if (typeof value !== "string") return value;
  const absent = new Set<string>();
  for (const match of value.matchAll(TEMPLATE_RE)) {
    const name = match[1]!;
    if (!Object.hasOwn(context, name)) absent.add(name);
  }
  if (absent.size > 0) {
    const missing = Array.from(absent).sort(compareCodePoints).join(", ");
    throw new ProfileError(`no value for ${missing}`);
  }
  return value.replace(TEMPLATE_RE, (_m, name: string) => context[name]!);
}

export function exportContext(
  profile: Profile,
  otlpEndpoint?: string | null,
): Record<string, string> {
  const endpoint = (otlpEndpoint || DEFAULT_OTLP_ENDPOINT).replace(/\/+$/, "");
  return {
    otlp_endpoint: endpoint,
    otlp_protocol: OTLP_HTTP_PROTOCOL,
    service_name: profile.serviceNames[0]!,
  };
}

export const transportContext = exportContext;
