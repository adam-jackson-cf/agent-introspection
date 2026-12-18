import type { ListOptions } from "./qa_db_read";
import {
  CATEGORIES,
  DEFAULT_DB,
  SEVERITIES,
  SOURCE_ROLES,
  STATUSES,
} from "./qa_db_schema";
import type { AddOptions, UpdateOptions } from "./qa_db_write";

export interface ParsedFlags {
  values: Map<string, string>;
  multi: Map<string, string[]>;
  booleans: Set<string>;
}

export class CliUsageError extends Error {}

export const HELP_TEXT: Record<string, string> = {
  root: [
    "Usage: bun qa_db.ts [--db <path>] <command> [options]",
    "",
    "Commands: init, add, update, delete, get, list, summary, selftest (--self-test)",
    `Choices: source-role=${SOURCE_ROLES.join("|")}`,
    `         category=${CATEGORIES.join("|")}`,
    `         severity=${SEVERITIES.join("|")}`,
    `         status=${STATUSES.join("|")}`,
  ].join("\n"),
  init: "Usage: bun qa_db.ts [--db <path>] init",
  selftest: "Usage: bun qa_db.ts selftest | --self-test",
  summary: "Usage: bun qa_db.ts [--db <path>] summary",
  add: [
    "Usage: bun qa_db.ts [--db <path>] add --source-role <role> --category <cat> --severity <sev> --title <t> --summary <s> [options]",
    `  --source-role (${SOURCE_ROLES.join("|")})  --category (${CATEGORIES.join("|")})`,
    `  --severity (${SEVERITIES.join("|")})  --status (${STATUSES.join("|")}, default open)`,
    "  --fingerprint, --route, --scope, --repro, --expected, --observed, --evidence (repeatable), --suspected-file (repeatable)",
  ].join("\n"),
  update: [
    "Usage: bun qa_db.ts [--db <path>] update --id <int> [options]",
    "  --actor (default qa-agent), --note, --status, --severity, --category, --title, --summary,",
    "  --route, --scope, --repro, --expected, --observed, --evidence (repeatable),",
    "  --suspected-file (repeatable), --resolution-note, --fix-commit, --touch",
  ].join("\n"),
  delete: "Usage: bun qa_db.ts [--db <path>] delete --id <int>",
  get: "Usage: bun qa_db.ts [--db <path>] get --id <int>",
  list: [
    "Usage: bun qa_db.ts [--db <path>] list [options]",
    `  --status (${STATUSES.join("|")})  --source-role (${SOURCE_ROLES.join("|")})`,
    `  --category (${CATEGORIES.join("|")})  --severity (${SEVERITIES.join("|")})`,
    "  --route <substr>  --json",
  ].join("\n"),
};

interface FlagSpec {
  values?: readonly string[];
  multi?: readonly string[];
  booleans?: readonly string[];
}

function splitFlagToken(token: string): {
  flag: string;
  inlineVal: string | undefined;
} {
  if (!token.startsWith("--")) {
    throw new CliUsageError(`Unexpected positional argument: ${token}`);
  }
  const eq = token.indexOf("=");
  return eq >= 0
    ? { flag: token.slice(0, eq), inlineVal: token.slice(eq + 1) }
    : { flag: token, inlineVal: undefined };
}

function recordValueFlag(
  flag: string,
  val: string | undefined,
  isMulti: boolean,
  parsed: ParsedFlags,
): void {
  if (val === undefined) {
    throw new CliUsageError(`Missing value for ${flag}`);
  }
  if (isMulti) {
    const list = parsed.multi.get(flag) ?? [];
    list.push(val);
    parsed.multi.set(flag, list);
  } else {
    parsed.values.set(flag, val);
  }
}

function recordBoolFlag(
  flag: string,
  inlineVal: string | undefined,
  parsed: ParsedFlags,
): void {
  if (inlineVal !== undefined) {
    throw new CliUsageError(`Flag ${flag} does not take a value`);
  }
  parsed.booleans.add(flag);
}

export function parseFlagTokens(
  tokens: readonly string[],
  spec: FlagSpec,
): ParsedFlags {
  const allowedValue = new Set(spec.values);
  const allowedMulti = new Set(spec.multi);
  const allowedBool = new Set(spec.booleans);
  const parsed: ParsedFlags = {
    values: new Map(),
    multi: new Map(),
    booleans: new Set(),
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const { flag, inlineVal } = splitFlagToken(tokens[i] ?? "");
    if (allowedBool.has(flag)) {
      recordBoolFlag(flag, inlineVal, parsed);
      continue;
    }
    const isMulti = allowedMulti.has(flag);
    if (!allowedValue.has(flag) && !isMulti) {
      throw new CliUsageError(`Unknown option: ${flag}`);
    }
    const val = inlineVal ?? tokens[++i];
    recordValueFlag(flag, val, isMulti, parsed);
  }
  return parsed;
}

function requireFlag(flags: ParsedFlags, name: string): string {
  const val = flags.values.get(name);
  if (val === undefined) {
    throw new CliUsageError(`Missing required option: ${name}`);
  }
  return val;
}

export function requireIntFlag(flags: ParsedFlags, name: string): number {
  const raw = requireFlag(flags, name);
  if (!/^-?\d+$/.test(raw)) {
    throw new CliUsageError(`Option ${name} must be an integer, got: ${raw}`);
  }
  return Number.parseInt(raw, 10);
}

function checkChoice(
  flag: string,
  val: string | undefined,
  choices: readonly string[],
): string | undefined {
  if (val !== undefined && !choices.includes(val)) {
    throw new CliUsageError(
      `Invalid value for ${flag}: ${val} (choose from ${choices.join(", ")})`,
    );
  }
  return val;
}

export function parseAddOptions(tokens: readonly string[]): AddOptions {
  const flags = parseFlagTokens(tokens, {
    values: [
      "--source-role",
      "--category",
      "--severity",
      "--status",
      "--fingerprint",
      "--title",
      "--summary",
      "--route",
      "--scope",
      "--repro",
      "--expected",
      "--observed",
    ],
    multi: ["--evidence", "--suspected-file"],
  });
  const sourceRole = requireFlag(flags, "--source-role");
  const category = requireFlag(flags, "--category");
  const severity = requireFlag(flags, "--severity");
  const status = flags.values.get("--status") ?? "open";
  checkChoice("--source-role", sourceRole, SOURCE_ROLES);
  checkChoice("--category", category, CATEGORIES);
  checkChoice("--severity", severity, SEVERITIES);
  checkChoice("--status", status, STATUSES);
  return {
    sourceRole,
    category,
    severity,
    status,
    fingerprint: flags.values.get("--fingerprint") ?? "",
    title: requireFlag(flags, "--title"),
    summary: requireFlag(flags, "--summary"),
    route: flags.values.get("--route") ?? "",
    scope: flags.values.get("--scope") ?? "",
    repro: flags.values.get("--repro") ?? "",
    expected: flags.values.get("--expected") ?? "",
    observed: flags.values.get("--observed") ?? "",
    evidence: flags.multi.get("--evidence") ?? [],
    suspectedFile: flags.multi.get("--suspected-file") ?? [],
  };
}

export function parseUpdateOptions(tokens: readonly string[]): UpdateOptions {
  const flags = parseFlagTokens(tokens, {
    values: [
      "--id",
      "--actor",
      "--note",
      "--status",
      "--severity",
      "--category",
      "--title",
      "--summary",
      "--route",
      "--scope",
      "--repro",
      "--expected",
      "--observed",
      "--resolution-note",
      "--fix-commit",
    ],
    multi: ["--evidence", "--suspected-file"],
    booleans: ["--touch"],
  });
  return {
    id: requireIntFlag(flags, "--id"),
    actor: flags.values.get("--actor") ?? "qa-agent",
    note: flags.values.get("--note") ?? "",
    status: checkChoice("--status", flags.values.get("--status"), STATUSES),
    severity: checkChoice(
      "--severity",
      flags.values.get("--severity"),
      SEVERITIES,
    ),
    category: checkChoice(
      "--category",
      flags.values.get("--category"),
      CATEGORIES,
    ),
    title: flags.values.get("--title"),
    summary: flags.values.get("--summary"),
    route: flags.values.get("--route"),
    scope: flags.values.get("--scope"),
    repro: flags.values.get("--repro"),
    expected: flags.values.get("--expected"),
    observed: flags.values.get("--observed"),
    evidence: flags.multi.get("--evidence"),
    suspectedFile: flags.multi.get("--suspected-file"),
    resolutionNote: flags.values.get("--resolution-note"),
    fixCommit: flags.values.get("--fix-commit"),
    touch: flags.booleans.has("--touch"),
  };
}

export function parseListOptions(tokens: readonly string[]): ListOptions {
  const flags = parseFlagTokens(tokens, {
    values: [
      "--status",
      "--source-role",
      "--category",
      "--severity",
      "--route",
    ],
    booleans: ["--json"],
  });
  return {
    status: checkChoice("--status", flags.values.get("--status"), STATUSES),
    sourceRole: checkChoice(
      "--source-role",
      flags.values.get("--source-role"),
      SOURCE_ROLES,
    ),
    category: checkChoice(
      "--category",
      flags.values.get("--category"),
      CATEGORIES,
    ),
    severity: checkChoice(
      "--severity",
      flags.values.get("--severity"),
      SEVERITIES,
    ),
    route: flags.values.get("--route") ?? "",
    json: flags.booleans.has("--json"),
  };
}

export function extractDbAndCmd(args: readonly string[]): {
  dbPath: string;
  cmd: string | undefined;
  rest: string[];
} {
  let dbPath = DEFAULT_DB;
  const remaining: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i] ?? "";
    if (tok === "--db") {
      const next = args[++i];
      if (next === undefined) {
        throw new CliUsageError("Missing value for --db");
      }
      dbPath = next;
    } else if (tok.startsWith("--db=")) {
      dbPath = tok.slice("--db=".length);
    } else {
      remaining.push(tok);
    }
  }
  const [cmd, ...rest] = remaining;
  return { dbPath, cmd, rest };
}
