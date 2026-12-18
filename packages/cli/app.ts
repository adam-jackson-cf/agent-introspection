/**
 * Root CLI parser, command dispatcher, egress sanitizer, and exit-code mapper.
 *
 * Parity port of `src/agent_introspection/cli/app.py`.
 */

import { sanitizeJson } from "../core/egress";
import {
  logLine,
  scheduleInstall,
  scheduleRemove,
  scheduleStatus,
} from "../host/schedule";
import {
  classifyCliExitCode,
  formatCliError,
  formatUsageError,
} from "./app-errors";
import {
  CliHelpRequested,
  CliUsageError,
  CliValidationError,
  EXIT_CONFIG,
  EXIT_CONFLICT,
  EXIT_FACTS,
  EXIT_INTERNAL,
  EXIT_USAGE,
  EXIT_VALIDATION,
  boolArg,
  createParser,
  optStrArg,
  strArg,
  type CommandParser,
  type ParsedArgs,
} from "./args";
import {
  PACKAGE_VERSION,
  defaultCliContext,
  type CliContext,
  type CliContextOverrides,
  type Handler,
} from "./context";
import { addDiagnoseParser, diagnoseCommand } from "./diagnose";
import { addFactsParser, factsCommand, type ScheduleOps } from "./facts";
import { ONBOARDING_HANDLERS, addOnboardingParsers } from "./onboarding";
import { addProbeParser, probeCommand } from "./probe";
import {
  addGatewayParser,
  addRelayParser,
  gatewayCommand,
  relayCommand,
} from "./telemetry";

export {
  CliValidationError,
  EXIT_CONFIG,
  EXIT_CONFLICT,
  EXIT_FACTS,
  EXIT_INTERNAL,
  EXIT_USAGE,
  EXIT_VALIDATION,
};

export interface MainOptions extends CliContextOverrides {
  readonly handlers?: Readonly<Record<string, Handler>> | undefined;
}

/** Build the complete `agent-introspection` root CLI argument parser. */
export function buildParser(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CommandParser {
  const parser = createParser("agent-introspection");
  parser.addOption("--config", {
    defaultValue: env["AGENT_INTROSPECTION_CONFIG"] ?? null,
  });
  const commands = parser.addSubparsers("command", { required: true });
  addFactsParser(commands);
  addDiagnoseParser(commands);
  addProbeParser(commands);
  addRelayParser(commands);
  addGatewayParser(commands);
  addOnboardingParsers(commands);
  return parser;
}

function buildScheduleOps(ctx: CliContext): ScheduleOps {
  return {
    install: (configPath) => scheduleInstall(configPath, ctx.scheduler),
    status: () => scheduleStatus(ctx.scheduler),
    remove: () => scheduleRemove(ctx.scheduler),
  };
}

function createDispatchTable(
  overrides?: Readonly<Record<string, Handler>>,
): Readonly<Record<string, Handler>> {
  const base: Record<string, Handler> = {
    facts: (args, ctx) =>
      factsCommand(args, {
        clickhouse: ctx.machine.clickhouse,
        typesafe: ctx.typesafe,
        scheduleOps: buildScheduleOps(ctx),
        diagnostic: ctx.diagnostic,
      }),
    diagnose: (args, ctx) => diagnoseCommand(args, ctx),
    probe: (args, ctx) =>
      probeCommand(args, { clickhouse: ctx.machine.clickhouse }),
    relay: (args, ctx) =>
      relayCommand(args, {
        omp: ctx.omp,
        home: ctx.home,
        env: ctx.env,
      }),
    gateway: (args, ctx) =>
      gatewayCommand(args, {
        omp: ctx.omp,
        home: ctx.home,
        env: ctx.env,
      }),
    ...ONBOARDING_HANDLERS,
  };
  return overrides ? { ...base, ...overrides } : base;
}

function emitOutput(value: unknown, log: boolean, ctx: CliContext): void {
  const [line] = sanitizeJson(value, {
    sortKeys: true,
    warn: ctx.diagnostic,
  });
  if (log) {
    logLine(line);
  } else {
    ctx.stdout(line);
  }
}

function failOutput(error: unknown, log: boolean, ctx: CliContext): number {
  const code = classifyCliExitCode(error);
  const message = formatCliError(error);
  if (log) {
    logLine(message);
  } else {
    ctx.diagnostic(message);
  }
  return code;
}

function isCheckedCommand(args: ParsedArgs): boolean {
  const command = strArg(args, "command");
  return (
    command === "doctor" ||
    command === "setup" ||
    optStrArg(args, "facts_command") === "verify" ||
    (command === "relay" && optStrArg(args, "relay_command") === "doctor")
  );
}

function parseCliArgs(
  argv: readonly string[],
  ctx: CliContext,
): ParsedArgs | number {
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-V")) {
    ctx.stdout(`agent-introspection ${PACKAGE_VERSION}`);
    return 0;
  }
  try {
    return buildParser(ctx.env).parse(argv);
  } catch (error) {
    if (error instanceof CliHelpRequested) {
      ctx.stdout(error.helpText.replace(/\n$/, ""));
      return 0;
    }
    if (error instanceof CliUsageError) {
      ctx.diagnostic(formatUsageError(error));
      return EXIT_USAGE;
    }
    return failOutput(error, false, ctx);
  }
}

/** Run the `agent-introspection` CLI and return its process exit code. */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  options: MainOptions = {},
): Promise<number> {
  const ctx = defaultCliContext(options);
  const parsed = parseCliArgs(argv, ctx);
  if (typeof parsed === "number") return parsed;

  const log = boolArg(parsed, "log");
  const table = createDispatchTable(options.handlers);
  const command = strArg(parsed, "command");
  const handler = table[command];
  if (handler === undefined) {
    return failOutput(
      new CliValidationError(`unknown command: '${command}'`),
      log,
      ctx,
    );
  }

  let result: Record<string, unknown>;
  try {
    result = await handler(parsed, ctx);
  } catch (error) {
    return failOutput(error, log, ctx);
  }

  try {
    emitOutput(result, log, ctx);
  } catch (error) {
    return failOutput(error, log, ctx);
  }

  const failed = isCheckedCommand(parsed) && !result["passed"];
  return failed ? EXIT_FACTS : 0;
}
