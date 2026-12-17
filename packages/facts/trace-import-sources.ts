/**
 * Trace-import source overrides, default root discovery, and date-window
 * resolution.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import.py`.
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
  NS_PER_SEC,
  normalizeHarnessName,
  parseTimestampNs,
  type SupportedHarness,
} from "./trace-import-rows";

export const SCHEMA_VERSION = "agent-introspection.trace-import/1";
export const INSERT_BATCH_ROWS = 1000;
export const DEFAULT_DAYS = 30;
export const DEFAULT_DATABASE = "introspection";
export const DEFAULT_ROLLUP_HISTORY_DAYS = 89;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const END_OF_DAY_OFFSET_NS = 86_399_999_999_000n; // 1 day - 1 microsecond

export interface SourceOverride {
  readonly harness: SupportedHarness;
  readonly path: string;
}

export interface ImportOptions {
  readonly harnesses?: readonly SupportedHarness[] | undefined;
  readonly sources?: readonly SourceOverride[] | undefined;
  readonly useDefaults?: boolean | undefined;
  readonly days?: number | null | undefined;
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly maxFilesPerHarness?: number | undefined;
  readonly hostName?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly includeExisting?: boolean | undefined;
  readonly refresh?: boolean | undefined;
  readonly homeDir?: string | null | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly now?: Date | null | undefined;
}

export function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return join(homedir(), raw.slice(2));
  }
  return raw;
}

export function parseSourceArg(raw: string): SourceOverride {
  const eqIdx = raw.indexOf("=");
  if (eqIdx < 0) {
    throw new Error(
      `invalid --source ${JSON.stringify(raw)}; expected <harness>=<path>`,
    );
  }
  const hRaw = raw.slice(0, eqIdx);
  const pRaw = raw.slice(eqIdx + 1);
  const harness = normalizeHarnessName(hRaw);
  const pathText = pRaw.trim();
  if (!pathText) {
    throw new Error(`empty path in --source ${JSON.stringify(raw)}`);
  }
  return { harness, path: expandHome(pathText) };
}

function parseDateOnlyNs(cleaned: string, endOfDay: boolean): bigint {
  const match = DATE_ONLY_RE.exec(cleaned);
  if (match === null)
    throw new Error(`invalid date ${JSON.stringify(cleaned)}`);
  const y = Number.parseInt(match[1] ?? "0", 10);
  const m = Number.parseInt(match[2] ?? "0", 10);
  const d = Number.parseInt(match[3] ?? "0", 10);
  const ms = Date.UTC(y, m - 1, d, 0, 0, 0);
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`invalid date ${JSON.stringify(cleaned)}`);
  }
  const startNs = BigInt(Math.floor(ms / 1000)) * NS_PER_SEC;
  return endOfDay ? startNs + END_OF_DAY_OFFSET_NS : startNs;
}

function resolveDateBound(value: string, endOfDay: boolean): bigint {
  const cleaned = value.trim();
  if (DATE_ONLY_RE.test(cleaned)) {
    return parseDateOnlyNs(cleaned, endOfDay);
  }
  const parsed = parseTimestampNs(cleaned);
  if (parsed === null) {
    throw new Error(`invalid date/timestamp ${JSON.stringify(value)}`);
  }
  return parsed;
}

function resolveSinceBound(
  since: string | null | undefined,
  days: number | null,
  now: Date,
): bigint | null {
  if (since) return resolveDateBound(since, false);
  if (days === null || days === 0) return null;
  if (days < 0) throw new Error("--days must be >= 0");
  const shifted = new Date(now.getTime() - days * 86_400_000);
  const midnightMs = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  return BigInt(Math.floor(midnightMs / 1000)) * NS_PER_SEC;
}

export function resolveWindow(
  options: ImportOptions,
): [bigint | null, bigint | null] {
  const days = options.days === undefined ? DEFAULT_DAYS : options.days;
  if (options.since && days !== null && days !== DEFAULT_DAYS) {
    throw new Error("pass either --days or --since, not both");
  }
  const sinceNs = resolveSinceBound(
    options.since,
    days,
    options.now ?? new Date(),
  );
  const untilNs = options.until ? resolveDateBound(options.until, true) : null;
  if (sinceNs !== null && untilNs !== null && sinceNs > untilNs) {
    throw new Error("--since must not be later than --until");
  }
  return [sinceNs, untilNs];
}

export function dedupPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const expanded = expandHome(raw);
    const key = resolve(expanded);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(expanded);
    }
  }
  return out;
}

function orcaCodexSessions(home: string): string[] {
  const base = join(
    home,
    "Library",
    "Application Support",
    "orca",
    "codex-accounts",
  );
  let entries: string[];
  try {
    entries = [...readdirSync(base)].sort();
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const candidate = join(base, entry, "home", "sessions");
    if (existsSync(candidate)) found.push(candidate);
  }
  return found;
}

function codexSourceCandidates(
  home: string,
  environ: Readonly<Record<string, string | undefined>>,
): string[] {
  const out: string[] = [];
  const codexHome = (environ["CODEX_HOME"] ?? "").trim();
  if (codexHome) {
    out.push(join(expandHome(codexHome), "sessions"));
    out.push(join(expandHome(codexHome), "archived_sessions"));
  }
  out.push(join(home, ".codex", "sessions"));
  out.push(join(home, ".codex", "archived_sessions"));
  out.push(...orcaCodexSessions(home));
  return out;
}

export function defaultSourceRoots(
  harness: string,
  opts: {
    readonly homeDir?: string | null | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): string[] {
  const home = expandHome(opts.homeDir ?? homedir());
  const environ = opts.env ?? process.env;
  if (harness === "claude-code") {
    const candidates = [join(home, ".claude", "projects")];
    const cfgDir = (environ["CLAUDE_CONFIG_DIR"] ?? "").trim();
    if (cfgDir) candidates.push(join(expandHome(cfgDir), "projects"));
    return dedupPaths(candidates);
  }
  if (harness === "codex") {
    return dedupPaths(codexSourceCandidates(home, environ));
  }
  if (harness === "oh-my-pi") {
    return dedupPaths([
      join(home, ".omp", "agent", "sessions"),
      join(home, ".omp", "agent", "custom-session-files"),
    ]);
  }
  if (harness === "antigravity-cli") {
    return dedupPaths([join(home, ".gemini", "antigravity-cli", "brain")]);
  }
  return [];
}

export function resolveHarnessRoots(
  harness: string,
  options: ImportOptions,
): [string, "agreed" | "default"][] {
  const explicit = (options.sources ?? [])
    .filter((src) => src.harness === harness)
    .map((src) => src.path);
  if (explicit.length > 0) {
    return dedupPaths(explicit).map((p) => [p, "agreed"]);
  }
  if (options.useDefaults === false) return [];
  return defaultSourceRoots(harness, {
    homeDir: options.homeDir,
    env: options.env,
  }).map((p) => [p, "default"]);
}
