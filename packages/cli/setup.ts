/**
 * CLI parser and dispatcher for `agent-introspection setup`.
 *
 * Parity port of `src/agent_introspection/cli/setup.py`.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { redactErrorText } from "../core/egress";
import { setupLines } from "../host/report-summary";
import { DEFAULT_BACKFILL_DAYS, run as runSetupFlow } from "../host/setup";
import {
  CliUsageError,
  boolArg,
  intArg,
  optIntArg,
  optStrArg,
  strListArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";
import { defaultCliContext, type CliContext } from "./context";

function handleDoubleQuoted(text: string, start: number): [string, number] {
  let out = "";
  let idx = start;
  while (idx < text.length) {
    const ch = text[idx]!;
    if (ch === '"') return [out, idx + 1];
    if (ch === "\\" && idx + 1 < text.length) {
      const next = text[idx + 1]!;
      out += ['"', "\\", "$", "`", "\n"].includes(next) ? next : `\\${next}`;
      idx += 2;
    } else {
      out += ch;
      idx += 1;
    }
  }
  throw new CliUsageError("No closing quotation");
}

function handleSingleQuoted(text: string, start: number): [string, number] {
  const end = text.indexOf("'", start);
  if (end < 0) throw new CliUsageError("No closing quotation");
  return [text.slice(start, end), end + 1];
}

function consumeShellToken(text: string, start: number): [string, number] {
  let out = "";
  let idx = start;
  while (idx < text.length && !/\s/.test(text[idx]!)) {
    const ch = text[idx]!;
    if (ch === "'") {
      const [part, next] = handleSingleQuoted(text, idx + 1);
      out += part;
      idx = next;
    } else if (ch === '"') {
      const [part, next] = handleDoubleQuoted(text, idx + 1);
      out += part;
      idx = next;
    } else if (ch === "\\") {
      if (idx + 1 >= text.length)
        throw new CliUsageError("No escaped character");
      out += text[idx + 1]!;
      idx += 2;
    } else {
      out += ch;
      idx += 1;
    }
  }
  return [out, idx];
}

/** POSIX shell-word tokenizer matching Python `shlex.split` for command options. */
export function parseCommandArgv(text: string): string[] {
  const tokens: string[] = [];
  let idx = 0;
  while (idx < text.length) {
    while (idx < text.length && /\s/.test(text[idx]!)) idx += 1;
    if (idx >= text.length) break;
    const [token, next] = consumeShellToken(text, idx);
    tokens.push(token);
    idx = next;
  }
  if (tokens.length === 0) {
    throw new CliUsageError("a command needs at least one argument");
  }
  return tokens;
}

function expandConfigPath(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === "~") return resolve(homedir());
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return resolve(join(homedir(), raw.slice(2)));
  }
  return resolve(raw);
}

function optCommandArgv(
  args: ParsedArgs,
  key: string,
): readonly string[] | null {
  const value = args[key];
  if (!Array.isArray(value)) return null;
  const items = value.filter(
    (item): item is string => typeof item === "string",
  );
  return items.length > 0 ? items : null;
}

/** Register `setup` subcommand on the root CLI parser. */
export function addSetupParser(commands: SubparsersBuilder): void {
  commands
    .addParser("setup", {
      help: "install Agent Introspection on this machine in one run (--dry-run first)",
      description:
        "Write the config, check SigNoz, install and backfill the facts, " +
        "configure each enabled harness (export settings and activity hooks), schedule " +
        "the sync, start the dashboard service, and run doctor, stopping at the first " +
        "failing step. Every step is idempotent, so a rerun is a reinstall. Options set " +
        "config keys; anything not given keeps its default. Never installs SigNoz. " +
        "Prints a line to stderr as each step starts and ends, then a summary of the " +
        "files it changed, doctor's result, and next steps; the JSON report goes to stdout.",
    })
    .addFlag("--dry-run", "report each step, change nothing")
    .addOption("--clickhouse-url", {
      help: "[signoz] clickhouse_url (default 127.0.0.1:8123)",
    })
    .addOption("--clickhouse-user", {
      help: "[signoz] clickhouse_user (default `default`)",
    })
    .addOption("--clickhouse-password-command", {
      parse: parseCommandArgv,
      help: "[signoz] clickhouse_password_command, as one quoted command that prints it",
    })
    .addOption("--otlp-endpoint", {
      help: "[signoz] otlp_endpoint (default 127.0.0.1:4318)",
    })
    .addFlag(
      "--allow-remote-clickhouse",
      "set [signoz] allow_remote_clickhouse = true for enterprise or container ClickHouse",
    )
    .addAppendOption("--harness", {
      defaultValue: null,
      metavar: "KEY",
      help:
        "a harness to enable, repeatable (default: claude-code and codex; omp's key is " +
        "oh-my-pi)",
    })
    .addFlag(
      "--prompt-export",
      "also export prompt text for labels (SigNoz keeps it for its retention)",
    )
    .addOption("--typesafe-key-command", {
      parse: parseCommandArgv,
      help: "[labels] typesafe_key_command, as one quoted command that prints the key",
    })
    .addIntOption("--backfill-days", {
      defaultValue: DEFAULT_BACKFILL_DAYS,
      metavar: "N",
    })
    .addFlag(
      "--no-schedule",
      "do not install the OS sync timer (ClickHouse views still refresh on schedule)",
    )
    .addFlag("--no-dashboard", "do not install the dashboard service")
    .addIntOption("--dashboard-port", {
      metavar: "PORT",
      help: "[dashboard] port the dashboard service listens on (default 4173)",
    })
    .addOption("--repo", {
      defaultValue: null,
      help: "checkout or pre-built dashboard directory (default: auto-detect checkout or installed package)",
    });
}

/** Execute a parsed `agent-introspection setup` command. */
export async function setupCommand(
  args: ParsedArgs,
  ctx: CliContext = defaultCliContext(),
): Promise<Record<string, unknown>> {
  const harnesses = strListArg(args, "harness");
  const report = await runSetupFlow(
    {
      configPath: expandConfigPath(optStrArg(args, "config")),
      clickhouseUrl: optStrArg(args, "clickhouse_url"),
      clickhouseUser: optStrArg(args, "clickhouse_user"),
      clickhousePasswordCommand: optCommandArgv(
        args,
        "clickhouse_password_command",
      ),
      otlpEndpoint: optStrArg(args, "otlp_endpoint"),
      allowRemoteClickhouse: boolArg(args, "allow_remote_clickhouse"),
      harnesses: harnesses.length > 0 ? harnesses : null,
      promptExport: boolArg(args, "prompt_export"),
      typesafeKeyCommand: optCommandArgv(args, "typesafe_key_command"),
      backfillDays: intArg(args, "backfill_days", DEFAULT_BACKFILL_DAYS),
      installSchedule: !boolArg(args, "no_schedule"),
      dashboard: !boolArg(args, "no_dashboard"),
      dashboardPort: optIntArg(args, "dashboard_port"),
      repo: optStrArg(args, "repo"),
      dryRun: boolArg(args, "dry_run"),
      omp: ctx.omp,
      scheduler: ctx.scheduler,
      machine: ctx.machine,
      home: ctx.home,
      env: ctx.env,
    },
    (line) => ctx.diagnostic(redactErrorText(line)),
  );
  const record = report as unknown as Record<string, unknown>;
  for (const line of setupLines(record)) {
    ctx.diagnostic(redactErrorText(line));
  }
  return record;
}
