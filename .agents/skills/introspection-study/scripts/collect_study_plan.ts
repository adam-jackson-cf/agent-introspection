import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export const SCHEMA_VERSION = "introspection-study-digest/1";
export const STRATIFIED_CATEGORIES = [
  "code_generation",
  "prose_generation",
  "sandbox_automation",
] as const;

export type StratifiedCategory = (typeof STRATIFIED_CATEGORIES)[number];
export type WindowMode = "calendar" | "active_days";
export type JsonObject = Record<string, unknown>;
export type CommandRunner = (
  cmd: readonly string[],
) => readonly [JsonObject, string];

export interface StudyOptions {
  readonly asOf: string;
  readonly days?: number;
  readonly buckets?: readonly string[];
  readonly config?: string | null;
  readonly cliBin?: string | readonly string[];
  readonly recentDays?: number;
  readonly priorDays?: number;
  readonly baselineDays?: number;
  readonly windowMode?: WindowMode;
}

export interface ResolvedStudyOptions {
  readonly asOf: string;
  readonly days: number;
  readonly buckets: readonly string[];
  readonly config: string | null;
  readonly cliBin: readonly string[];
  readonly recentDays: number;
  readonly priorDays: number;
  readonly baselineDays: number;
  readonly windowMode: WindowMode;
}

interface ScopeFilter {
  readonly bucketClass?: string;
  readonly bucket?: string;
  readonly includeUnattributed?: boolean;
}

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseBuckets(rawValues: readonly string[]): string[] {
  const seen: string[] = [];
  for (const raw of rawValues) {
    for (const part of raw.split(",")) {
      const name = part.trim();
      if (name && !seen.includes(name)) {
        seen.push(name);
      }
    }
  }
  return seen;
}

export function splitCliCommand(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return ["agent-introspection"];
  if (existsSync(trimmed)) {
    return trimmed.endsWith(".mjs") ? ["node", trimmed] : [trimmed];
  }
  if (/\s/.test(trimmed)) {
    return trimmed.split(/\s+/);
  }
  return [trimmed];
}

function findBundledCli(cwd: string, scriptDir: string): string | null {
  const candidates = [
    join(cwd, "dist", "agent-introspection.mjs"),
    resolve(scriptDir, "../../../..", "dist", "agent-introspection.mjs"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function resolveDefaultCliBin(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly cwd?: string;
    readonly scriptDir?: string;
  } = {},
): string[] {
  const env = options.env ?? process.env;
  const envBin = env["AGENT_INTROSPECTION_BIN"]?.trim();
  if (envBin) {
    return splitCliCommand(envBin);
  }
  const bundle = findBundledCli(
    options.cwd ?? process.cwd(),
    options.scriptDir ?? import.meta.dir,
  );
  return bundle ? ["node", bundle] : ["agent-introspection"];
}

export function resolveStudyOptions(opts: StudyOptions): ResolvedStudyOptions {
  const cliBin =
    opts.cliBin === undefined
      ? ["agent-introspection"]
      : typeof opts.cliBin === "string"
        ? splitCliCommand(opts.cliBin)
        : [...opts.cliBin];
  return {
    asOf: opts.asOf,
    days: opts.days ?? 90,
    buckets: opts.buckets ? [...opts.buckets] : [],
    config: opts.config ?? null,
    cliBin,
    recentDays: opts.recentDays ?? 14,
    priorDays: opts.priorDays ?? 42,
    baselineDays: opts.baselineDays ?? 60,
    windowMode: opts.windowMode ?? "calendar",
  };
}

export function buildCliCommand(
  cliBin: string | readonly string[],
  config: string | null | undefined,
  subargs: readonly string[],
): string[] {
  const prefix =
    typeof cliBin === "string" ? splitCliCommand(cliBin) : [...cliBin];
  const cmd = [...prefix];
  if (config) {
    cmd.push("--config", config);
  }
  cmd.push(...subargs);
  return cmd;
}

function appendScopeFlags(args: string[], filter: ScopeFilter): string[] {
  if (filter.bucketClass) {
    args.push("--bucket-class", filter.bucketClass);
  }
  if (filter.bucket) {
    args.push("--bucket", filter.bucket);
  }
  if (filter.includeUnattributed) {
    args.push("--include-unattributed");
  }
  return args;
}

function themesSubargs(
  opts: ResolvedStudyOptions,
  filter: ScopeFilter,
): string[] {
  return appendScopeFlags(
    [
      "diagnose",
      "themes",
      "--portfolio",
      "--days",
      String(opts.days),
      "--recent-days",
      String(opts.recentDays),
      "--prior-days",
      String(opts.priorDays),
      "--window-mode",
      opts.windowMode,
      "--as-of",
      opts.asOf,
    ],
    filter,
  );
}

function summarySubargs(
  opts: ResolvedStudyOptions,
  filter: ScopeFilter,
): string[] {
  return appendScopeFlags(
    [
      "diagnose",
      "summary",
      "--days",
      String(opts.days),
      "--window-mode",
      opts.windowMode,
    ],
    filter,
  );
}

function driftSubargs(
  opts: ResolvedStudyOptions,
  filter: ScopeFilter,
): string[] {
  return appendScopeFlags(
    [
      "diagnose",
      "drift",
      "--baseline-days",
      String(opts.baselineDays),
      "--recent-days",
      String(opts.recentDays),
    ],
    filter,
  );
}

export function planCommands(opts: StudyOptions): Record<string, string[]> {
  const r = resolveStudyOptions(opts);
  const cmd = (subargs: readonly string[]): string[] =>
    buildCliCommand(r.cliBin, r.config, subargs);

  const plan: Record<string, string[]> = {
    facts_status: cmd(["facts", "status"]),
    scope: cmd(["diagnose", "scope", "--days", String(r.days)]),
    cluster_errors: cmd([
      "facts",
      "cluster-errors",
      "--days",
      String(Math.min(r.days, 90)),
    ]),
  };
  for (const category of STRATIFIED_CATEGORIES) {
    plan[`summary:${category}`] = cmd(
      summarySubargs(r, { bucketClass: category }),
    );
    plan[`themes:${category}`] = cmd(
      themesSubargs(r, { bucketClass: category }),
    );
  }
  const codeUnattr: ScopeFilter = {
    bucketClass: "code_generation",
    includeUnattributed: true,
  };
  plan["summary:code_generation:unattributed"] = cmd(
    summarySubargs(r, codeUnattr),
  );
  plan["themes:code_generation:unattributed"] = cmd(
    themesSubargs(r, codeUnattr),
  );
  plan["drift:code_generation"] = cmd(
    driftSubargs(r, { bucketClass: "code_generation" }),
  );
  plan["drift:code_generation:unattributed"] = cmd(driftSubargs(r, codeUnattr));
  for (const bucket of r.buckets) {
    plan[`bucket_summary:${bucket}`] = cmd(summarySubargs(r, { bucket }));
    plan[`bucket_themes:${bucket}`] = cmd(themesSubargs(r, { bucket }));
    plan[`bucket_drift:${bucket}`] = cmd(driftSubargs(r, { bucket }));
  }
  return plan;
}
