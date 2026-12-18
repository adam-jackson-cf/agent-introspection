/**
 * CLI dispatcher for `agent-introspection facts ...` subcommands.
 *
 * Parity port of `src/agent_introspection/cli/facts.py` with injectable
 * `scheduleOps` so this module has zero Wave 1 dependency on `packages/host/`.
 */

import {
  SYSTEM_CLICKHOUSE,
  type ClickHouseAccess,
  type SqlRunner,
} from "../core/clickhouse";
import { loadConfig, requireHost, type AppConfig } from "../core/config";
import { SYSTEM_TYPESAFE, type TypeSafeAccess } from "../facts/classify";
import { DEFAULT_INVARIANT_DAYS, verifyInvariants } from "../facts/invariants";
import {
  backfill,
  compare,
  install,
  refreshNamed,
  runner,
  status,
  verify,
} from "../facts/store";
import {
  CliValidationError,
  boolArg,
  intArg,
  optStrArg,
  strArg,
  type ParsedArgs,
} from "./args";
import {
  buildImportOptions,
  resolveConfigPath,
  runImportCommand,
} from "./facts-import";
import {
  runClassifyLabels,
  runClusterErrors,
  runFactsBackup,
  runFactsRestore,
  runFactsSync,
} from "./facts-ops";
import { addFactsParser } from "./facts-parser";

export { addFactsParser, buildImportOptions };

export interface ScheduleOps {
  readonly install: (
    configPath: string | null,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  readonly status: () =>
    Record<string, unknown> | Promise<Record<string, unknown>>;
  readonly remove: () =>
    Record<string, unknown> | Promise<Record<string, unknown>>;
}

export interface FactsContext {
  readonly clickhouse?: ClickHouseAccess | undefined;
  readonly sqlRunner?: SqlRunner | undefined;
  readonly typesafe?: TypeSafeAccess | undefined;
  readonly scheduleOps?: ScheduleOps | undefined;
  readonly diagnostic?: ((message: string) => void) | undefined;
}

function defaultDiagnostic(message: string): void {
  process.stderr.write(`${message}\n`);
}

function appConfig(args: ParsedArgs): AppConfig {
  const cfgPath = optStrArg(args, "config");
  return loadConfig(cfgPath ?? undefined);
}

function createRunner(config: AppConfig, ctx: FactsContext): SqlRunner {
  if (ctx.sqlRunner !== undefined) {
    if (config.machine.additional) {
      requireHost(config, "this command needs SigNoz's ClickHouse");
    }
    return ctx.sqlRunner;
  }
  return runner(config, ctx.clickhouse ?? SYSTEM_CLICKHOUSE);
}

async function runScheduleCommand(
  args: ParsedArgs,
  scheduleOps: ScheduleOps | undefined,
): Promise<Record<string, unknown>> {
  if (scheduleOps === undefined) {
    throw new Error("scheduleOps must be provided to run `facts schedule`");
  }
  const sub = strArg(args, "schedule_command");
  if (sub === "install") {
    const configPath = resolveConfigPath(optStrArg(args, "config"));
    loadConfig(configPath ?? undefined);
    return await scheduleOps.install(configPath);
  }
  if (sub === "remove") {
    return await scheduleOps.remove();
  }
  if (sub === "status") {
    return await scheduleOps.status();
  }
  throw new CliValidationError(`unknown schedule subcommand: '${sub}'`);
}

async function runVerify(
  args: ParsedArgs,
  run: SqlRunner,
  config: AppConfig,
): Promise<Record<string, unknown>> {
  if (boolArg(args, "invariants")) {
    const days = intArg(args, "days", DEFAULT_INVARIANT_DAYS);
    return (await verifyInvariants(run, { days })) as unknown as Record<
      string,
      unknown
    >;
  }
  if (boolArg(args, "compare")) {
    return (await compare(run)) as unknown as Record<string, unknown>;
  }
  return (await verify(run, {
    enabled: config.harnessesEnabled,
  })) as unknown as Record<string, unknown>;
}

async function runRefresh(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  try {
    return (await refreshNamed(run, strArg(args, "refresher"))) as Record<
      string,
      unknown
    >;
  } catch (error) {
    if (error instanceof RangeError) {
      throw new CliValidationError(error.message, { cause: error });
    }
    throw error;
  }
}

async function dispatchStoreSubcommand(
  sub: string,
  args: ParsedArgs,
  run: SqlRunner,
  config: AppConfig,
  ctx: FactsContext,
): Promise<Record<string, unknown>> {
  const diagnostic = ctx.diagnostic ?? defaultDiagnostic;
  const typesafe = ctx.typesafe ?? SYSTEM_TYPESAFE;
  const handlers: Record<string, () => Promise<Record<string, unknown>>> = {
    verify: () => runVerify(args, run, config),
    install: async () =>
      (await install(run, {
        enabled: config.harnessesEnabled,
      })) as unknown as Record<string, unknown>,
    refresh: () => runRefresh(args, run),
    backfill: async () =>
      (await backfill(run, {
        days: intArg(args, "days", 90),
        progress: diagnostic,
      })) as unknown as Record<string, unknown>,
    status: async () =>
      (await status(run)) as unknown as Record<string, unknown>,
    sync: () => runFactsSync(args, run, config, typesafe, diagnostic),
    classify: () =>
      runClassifyLabels(
        run,
        config,
        typesafe,
        {
          days: intArg(args, "days", 2),
          limit: intArg(args, "limit", 60),
          relabel: boolArg(args, "relabel"),
          retryFailed: boolArg(args, "retry_failed"),
        },
        diagnostic,
      ),
    backup: () => runFactsBackup(args, run),
    restore: () => runFactsRestore(args, run),
    "cluster-errors": () => runClusterErrors(args, run),
  };
  const handler = handlers[sub];
  if (handler === undefined) {
    throw new CliValidationError(`unknown facts subcommand: '${sub}'`);
  }
  return handler();
}

/** Execute a parsed `agent-introspection facts ...` command. */
export async function factsCommand(
  args: ParsedArgs,
  ctx: FactsContext = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "facts_command");
  if (sub === "schedule") {
    return runScheduleCommand(args, ctx.scheduleOps);
  }
  const diagnostic = ctx.diagnostic ?? defaultDiagnostic;
  if (sub === "import") {
    return runImportCommand(
      args,
      () => createRunner(appConfig(args), ctx),
      diagnostic,
    );
  }
  const config = appConfig(args);
  const run = createRunner(config, ctx);
  return dispatchStoreSubcommand(sub, args, run, config, ctx);
}
