import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type JsonObject,
  type WindowMode,
  isRecord,
  parseBuckets,
} from "./collect_study_plan";

export class CliUsageError extends Error {}

export interface CliRunArgs {
  readonly asOf: string;
  readonly days: number;
  readonly buckets: readonly string[];
  readonly config: string | null;
  readonly out: string | null;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly baselineDays: number;
  readonly windowMode: WindowMode;
  readonly cliBin: string | null;
}

export type ParsedCliArgs =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly args: CliRunArgs };

export const HELP_TEXT = [
  "Usage: bun .agents/skills/introspection-study/scripts/collect_study.ts [options]",
  "",
  "Collect a pinned-window Agent Introspection study digest via official CLI.",
  "",
  "Options:",
  "  --as-of YYYY-MM-DD     ISO cutoff date (default: today UTC)",
  "  --days <int>           Study lookback window in days (default: 90)",
  "  --buckets <csv>        Flagship governed bucket(s), comma-separated or repeated",
  "  --config <path>        Optional agent-introspection config path",
  "  --out <path>           Write JSON digest to this path",
  "  --recent-days <int>    Recent comparison window in days (default: 14)",
  "  --prior-days <int>     Prior comparison window in days (default: 42)",
  "  --baseline-days <int>  Drift baseline window in days (default: 60)",
  "  --window-mode <mode>   calendar | active_days (default: calendar)",
  "  --cli <bin>            CLI binary/command override (alias: --cli-bin)",
  "  -h, --help             Show this help text",
].join("\n");

const VALUE_FLAGS = new Set([
  "--as-of",
  "--days",
  "--config",
  "--out",
  "--recent-days",
  "--prior-days",
  "--baseline-days",
  "--window-mode",
  "--cli",
  "--cli-bin",
]);

const HELP_FLAGS = new Set(["-h", "--help"]);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(raw: string): boolean {
  const match = ISO_DATE_RE.exec(raw);
  if (!match) return false;
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function expandHomePath(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
  return raw;
}

function splitFlagToken(token: string): {
  flag: string;
  inlineVal: string | undefined;
} {
  if (!token.startsWith("-")) {
    throw new CliUsageError(`Unexpected positional argument: ${token}`);
  }
  const eq = token.indexOf("=");
  return eq >= 0
    ? { flag: token.slice(0, eq), inlineVal: token.slice(eq + 1) }
    : { flag: token, inlineVal: undefined };
}

function parseIntOption(
  flag: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  if (!/^-?\d+$/.test(raw)) {
    throw new CliUsageError(`Option ${flag} must be an integer, got: ${raw}`);
  }
  return Number.parseInt(raw, 10);
}

function parseWindowMode(raw: string | undefined): WindowMode {
  if (raw === undefined || raw === "calendar") return "calendar";
  if (raw === "active_days") return "active_days";
  throw new CliUsageError(
    `Invalid value for --window-mode: ${raw} (choose from calendar, active_days)`,
  );
}

function tokenizeCliArgs(argv: readonly string[]): {
  help: boolean;
  values: Map<string, string>;
  buckets: string[];
} {
  const values = new Map<string, string>();
  const buckets: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (HELP_FLAGS.has(token)) {
      return { help: true, values, buckets };
    }
    const { flag, inlineVal } = splitFlagToken(token);
    if (flag !== "--buckets" && !VALUE_FLAGS.has(flag)) {
      throw new CliUsageError(`Unknown option: ${flag}`);
    }
    const val = inlineVal ?? argv[++i];
    if (val === undefined) {
      throw new CliUsageError(`Missing value for ${flag}`);
    }
    if (flag === "--buckets") {
      buckets.push(val);
    } else {
      values.set(flag, val);
    }
  }
  return { help: false, values, buckets };
}

export function parseCliArgs(
  argv: readonly string[],
  options?: { readonly todayIso?: string },
): ParsedCliArgs {
  const { help, values, buckets } = tokenizeCliArgs(argv);
  if (help) return { kind: "help" };
  const todayIso = options?.todayIso ?? new Date().toISOString().slice(0, 10);
  const cliOverride = values.get("--cli") ?? values.get("--cli-bin") ?? null;
  return {
    kind: "run",
    args: {
      asOf: values.get("--as-of") ?? todayIso,
      days: parseIntOption("--days", values.get("--days"), 90),
      buckets: parseBuckets(buckets),
      config: values.get("--config") ?? null,
      out: values.get("--out") ?? null,
      recentDays: parseIntOption(
        "--recent-days",
        values.get("--recent-days"),
        14,
      ),
      priorDays: parseIntOption("--prior-days", values.get("--prior-days"), 42),
      baselineDays: parseIntOption(
        "--baseline-days",
        values.get("--baseline-days"),
        60,
      ),
      windowMode: parseWindowMode(values.get("--window-mode")),
      cliBin: cliOverride,
    },
  };
}

function cleanSubprocessEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, val] of Object.entries(sourceEnv)) {
    if (!key.startsWith("GIT_") && val !== undefined) {
      env[key] = val;
    }
  }
  return env;
}

function parseJsonObject(stdout: string, cmd: readonly string[]): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`invalid JSON from ${cmd.join(" ")}: ${msg}`, {
      cause: err,
    });
  }
  if (!isRecord(parsed)) {
    throw new Error(`expected JSON object from ${cmd.join(" ")}`);
  }
  return parsed;
}

function formatFailureDetail(
  error: Error | undefined,
  status: number | null,
  stdout: string,
  stderr: string,
): string {
  return (
    error?.message ||
    stderr.trim() ||
    stdout.trim() ||
    `exit code ${status ?? "unknown"}`
  );
}

export function subprocessRunner(
  cmd: readonly string[],
): readonly [JsonObject, string] {
  const [binary, ...args] = cmd;
  if (!binary) {
    throw new Error("command cannot be empty");
  }
  const proc = spawnSync(binary, args, {
    encoding: "utf8",
    env: cleanSubprocessEnv(),
  });
  const stdout = typeof proc.stdout === "string" ? proc.stdout : "";
  const stderr = typeof proc.stderr === "string" ? proc.stderr : "";
  if (proc.error || proc.status !== 0) {
    const detail = formatFailureDetail(proc.error, proc.status, stdout, stderr);
    throw new Error(`command failed (${cmd.join(" ")}): ${detail}`);
  }
  return [parseJsonObject(stdout, cmd), stderr.trim()];
}
