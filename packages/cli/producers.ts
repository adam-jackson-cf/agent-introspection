/**
 * CLI parser and dispatcher for `agent-introspection producers ...`.
 *
 * Parity port of `src/agent_introspection/cli/producers.py`.
 */

import {
  SYSTEM_CLICKHOUSE,
  type ClickHouseAccess,
  type SqlRunner,
} from "../core/clickhouse";
import { loadConfig, requireHost, type AppConfig } from "../core/config";
import { redactHomePaths } from "../core/redact";
import {
  enabledHarnesses,
  loadRegistry,
  type Registry,
} from "../facts/registry";
import { runner } from "../facts/store";
import {
  DEFAULT_DAYS,
  FINGERPRINT_LIMIT,
  ProducerError,
  discover,
  draftTarget,
  fingerprint,
  fingerprintDir,
  fingerprintPath,
  profile,
  saveFingerprint,
  truncationNotes,
  writeDraft,
} from "../host/producers";
import {
  CliUsageError,
  CliValidationError,
  boolArg,
  intArg,
  optStrArg,
  parseIntArg,
  strArg,
  strListArg,
  type CommandParser,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";

export interface ProducersContext {
  readonly clickhouse?: ClickHouseAccess | undefined;
  readonly sqlRunner?: SqlRunner | undefined;
  readonly diagnostic?: ((message: string) => void) | undefined;
  readonly fingerprintDir?: string | undefined;
}

function defaultDiagnostic(message: string): void {
  process.stderr.write(`${message}\n`);
}

function parsePositiveDays(raw: string): number {
  const days = parseIntArg(raw);
  if (days < 1) {
    throw new CliUsageError("days must be at least 1");
  }
  return days;
}

function addDaysOption(parser: CommandParser): void {
  parser.addOption("--days", {
    parse: parsePositiveDays,
    defaultValue: DEFAULT_DAYS,
    help: `the window to read, in days back from now (default ${DEFAULT_DAYS})`,
  });
}

/** Register `producers discover|profile|fingerprint` subcommands on the root parser. */
export function addProducersParser(commands: SubparsersBuilder): void {
  const sub = commands
    .addParser("producers", {
      help: "identify and explore the services that send telemetry",
    })
    .addSubparsers("producers_command", { required: true });

  const discoverParser = sub.addParser("discover", {
    help: "list every service in SigNoz over the window, classed (read-only)",
  });
  addDaysOption(discoverParser);

  const profileParser = sub.addParser("profile", {
    help:
      "list one service's span, event, and key names with counts, and draft a " +
      "candidate profile (read-only unless --write)",
  });
  profileParser.addPositional("service", {
    help: "the service.name to explore",
  });
  addDaysOption(profileParser);
  profileParser
    .addOption("--write", {
      metavar: "PATH",
      defaultValue: null,
      help: "write the draft profile as TOML",
    })
    .addFlag("--force", "let --write replace an existing file");

  const fpParser = sub.addParser("fingerprint", {
    help:
      "record each service's span, event, and key names with counts " +
      "(read-only unless --save)",
  });
  fpParser.addPositional("services", {
    nargs: "*",
    metavar: "service",
    help: "default: the enabled registry harnesses",
  });
  addDaysOption(fpParser);
  fpParser.addFlag(
    "--save",
    "write each fingerprint to ~/.local/share/agent-introspection/fingerprints/",
  );
}

function createRunner(config: AppConfig, ctx: ProducersContext): SqlRunner {
  if (ctx.sqlRunner !== undefined) {
    if (config.machine.additional) {
      requireHost(config, "this command needs SigNoz's ClickHouse");
    }
    return ctx.sqlRunner;
  }
  return runner(config, ctx.clickhouse ?? SYSTEM_CLICKHOUSE);
}

function fingerprintServices(
  args: ParsedArgs,
  registry: Registry,
  config: AppConfig,
): string[] {
  const explicit = strListArg(args, "services");
  if (explicit.length > 0) return explicit;
  return [...enabledHarnesses(registry, config.harnessesEnabled)];
}

function prevalidateTargets(
  sub: string,
  args: ParsedArgs,
  registry: Registry,
  config: AppConfig,
  fpDir: string,
): void {
  const writePath = optStrArg(args, "write");
  if (sub === "profile" && writePath !== null) {
    draftTarget(writePath, { force: boolArg(args, "force") });
  }
  if (sub === "fingerprint" && boolArg(args, "save")) {
    for (const service of fingerprintServices(args, registry, config)) {
      fingerprintPath(fpDir, service);
    }
  }
}

async function runProfile(
  args: ParsedArgs,
  run: SqlRunner,
  registry: Registry,
  config: AppConfig,
  diagnostic: (message: string) => void,
): Promise<Record<string, unknown>> {
  const days = intArg(args, "days", DEFAULT_DAYS);
  const result = await profile(run, strArg(args, "service"), days, registry, {
    enabled: config.harnessesEnabled,
  });
  for (const note of truncationNotes(result)) {
    diagnostic(note);
  }
  const writePath = optStrArg(args, "write");
  let written: string | null = null;
  if (writePath !== null) {
    writeDraft(result.draft, writePath, { force: boolArg(args, "force") });
    written = writePath;
  }
  return {
    ...(result as unknown as Record<string, unknown>),
    written,
  };
}

async function runFingerprint(
  args: ParsedArgs,
  run: SqlRunner,
  registry: Registry,
  config: AppConfig,
  ctx: ProducersContext,
): Promise<Record<string, unknown>> {
  const diagnostic = ctx.diagnostic ?? defaultDiagnostic;
  const fpDir = ctx.fingerprintDir ?? fingerprintDir();
  const days = intArg(args, "days", DEFAULT_DAYS);
  const services = fingerprintServices(args, registry, config);
  const records = await fingerprint(run, services, days);
  for (const [service, record] of Object.entries(records)) {
    for (const [kind, dropped] of Object.entries(record.truncated)) {
      diagnostic(
        `${service} ${kind}: ${dropped} names past the limit of ${FINGERPRINT_LIMIT} dropped`,
      );
    }
  }
  const saved = boolArg(args, "save")
    ? Object.values(records).map((record) => saveFingerprint(record, fpDir))
    : [];
  return {
    days,
    fingerprints: records,
    saved: saved.map((savedPath) => redactHomePaths(savedPath)),
  };
}

/** Execute a parsed `agent-introspection producers ...` command. */
export async function producersCommand(
  args: ParsedArgs,
  ctx: ProducersContext = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "producers_command");
  const config = loadConfig(optStrArg(args, "config") ?? undefined);
  const registry = loadRegistry();
  const diagnostic = ctx.diagnostic ?? defaultDiagnostic;
  const fpDir = ctx.fingerprintDir ?? fingerprintDir();
  try {
    prevalidateTargets(sub, args, registry, config, fpDir);
    const run = createRunner(config, ctx);
    if (sub === "discover") {
      const days = intArg(args, "days", DEFAULT_DAYS);
      return (await discover(
        run,
        registry,
        config.harnessesEnabled,
        days,
      )) as unknown as Record<string, unknown>;
    }
    if (sub === "profile") {
      return await runProfile(args, run, registry, config, diagnostic);
    }
    if (sub === "fingerprint") {
      return await runFingerprint(args, run, registry, config, ctx);
    }
  } catch (error) {
    if (error instanceof ProducerError) {
      throw new CliValidationError(error.message, { cause: error });
    }
    throw error;
  }
  throw new CliValidationError(`unknown producers subcommand: '${sub}'`);
}
