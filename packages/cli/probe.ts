/**
 * CLI parser and dispatcher for `agent-introspection probe list|run|history`.
 *
 * Parity port of `src/agent_introspection/cli/probe.py`.
 */

import {
  FactsError,
  SYSTEM_CLICKHOUSE,
  type ClickHouseAccess,
  type SqlRunner,
} from "../core/clickhouse";
import {
  ConfigurationError,
  loadConfig,
  requireHost,
  type AppConfig,
} from "../core/config";
import {
  HARNESSES,
  listProbes,
  probeHistory,
  runProbes,
  type Executor,
  type ProbeRunConfig,
} from "../facts/probes";
import { runner } from "../facts/store";
import {
  CliValidationError,
  boolArg,
  intArg,
  optStrArg,
  strArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";

export interface ProbeContext {
  readonly clickhouse?: ClickHouseAccess | undefined;
  readonly sqlRunner?: SqlRunner | undefined;
  readonly probeExecutor?: Executor | undefined;
}

/** Register `probe list|run|history` subcommands on the root CLI parser. */
export function addProbeParser(commands: SubparsersBuilder): void {
  const probeSub = commands
    .addParser("probe", {
      help: "run transparent local micro-canary probes and compare history",
    })
    .addSubparsers("probe_command", { required: true });

  probeSub.addParser("list", {
    help: "list available probes, suite version, and dimensions (offline)",
  });

  const runParser = probeSub.addParser("run", {
    help: "run one or all probes against a harness",
  });
  runParser
    .addOption("--harness", {
      required: true,
      choices: HARNESSES,
      help: "target harness adapter",
    })
    .addOption("--model", { defaultValue: "", help: "optional model override" })
    .addOption("--effort", {
      defaultValue: "",
      help: "optional reasoning effort override",
    })
    .addOption("--probe", {
      defaultValue: "",
      help: "run only a single probe by ID",
    })
    .addFlag(
      "--dry-run",
      "materialize fixtures and verify baseline grades without invoking a harness",
    )
    .addFlag("--no-store", "do not store probe run results in ClickHouse");

  const historyParser = probeSub.addParser("history", {
    help: "summarize stored probe runs and recent vs baseline deltas",
  });
  historyParser
    .addIntOption("--days", { defaultValue: 90 })
    .addOption("--harness", { defaultValue: "" })
    .addOption("--model", { defaultValue: "" })
    .addOption("--probe", { defaultValue: "" });
}

function appConfig(args: ParsedArgs): AppConfig {
  const cfgPath = optStrArg(args, "config");
  return loadConfig(cfgPath ?? undefined);
}

function createRunner(config: AppConfig, ctx: ProbeContext): SqlRunner {
  if (ctx.sqlRunner !== undefined) {
    if (config.machine.additional) {
      requireHost(config, "this command needs SigNoz's ClickHouse");
    }
    return ctx.sqlRunner;
  }
  return runner(config, ctx.clickhouse ?? SYSTEM_CLICKHOUSE);
}

function rethrowAsValidation(error: unknown): never {
  if (
    error instanceof CliValidationError ||
    error instanceof FactsError ||
    error instanceof ConfigurationError
  ) {
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  throw new CliValidationError(message, { cause: error });
}

async function runCommand(
  args: ParsedArgs,
  ctx: ProbeContext,
): Promise<Record<string, unknown>> {
  const runConfig: ProbeRunConfig = {
    harness: strArg(args, "harness"),
    model: strArg(args, "model"),
    effort: strArg(args, "effort"),
    probe_id: strArg(args, "probe"),
    dry_run: boolArg(args, "dry_run"),
  };
  let runSql: SqlRunner | undefined;
  if (!runConfig.dry_run && !boolArg(args, "no_store")) {
    runSql = createRunner(appConfig(args), ctx);
  }
  try {
    const result = await runProbes(runConfig, {
      executor: ctx.probeExecutor,
      runSql,
    });
    return result as unknown as Record<string, unknown>;
  } catch (error) {
    rethrowAsValidation(error);
  }
}

async function historyCommand(
  args: ParsedArgs,
  ctx: ProbeContext,
): Promise<Record<string, unknown>> {
  const runSql = createRunner(appConfig(args), ctx);
  try {
    const result = await probeHistory(runSql, {
      days: intArg(args, "days", 90),
      harness: strArg(args, "harness"),
      model: strArg(args, "model"),
      probe_id: strArg(args, "probe"),
    });
    return result as unknown as Record<string, unknown>;
  } catch (error) {
    rethrowAsValidation(error);
  }
}

/** Execute a parsed `agent-introspection probe ...` command. */
export async function probeCommand(
  args: ParsedArgs,
  ctx: ProbeContext = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "probe_command");
  if (sub === "list") {
    return listProbes() as unknown as Record<string, unknown>;
  }
  if (sub === "run") {
    return runCommand(args, ctx);
  }
  if (sub === "history") {
    return historyCommand(args, ctx);
  }
  throw new CliValidationError(`unknown probe subcommand: '${sub}'`);
}
