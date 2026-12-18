/**
 * CLI parser and dispatcher for `agent-introspection harness list|configure|remove-hooks|impact`.
 *
 * Parity port of `src/agent_introspection/cli/harness.py`.
 */

import { collectorEndpoint } from "../core/config";
import { VERSION_TIMEOUT_SECONDS } from "../host/doctor-harness";
import {
  configure,
  harnessImpact,
  harnessList,
  removeHooks,
} from "../host/harness-config";
import {
  CliValidationError,
  boolArg,
  optStrArg,
  strArg,
  strListArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";
import { appConfig, defaultCliContext, type CliContext } from "./context";

/** Register `harness list|configure|remove-hooks|impact` subcommands on the root parser. */
export function addHarnessParser(commands: SubparsersBuilder): void {
  const harness = commands
    .addParser("harness", {
      help: "list, configure, and preview producer harnesses",
    })
    .addSubparsers("harness_command", { required: true });

  harness
    .addParser("list", {
      help:
        "every harness profile, whether it is enabled, its binary, and the installed " +
        "version (read-only)",
      description:
        "List every harness profile, whether this machine enables it, its " +
        "binary on PATH, and the version that binary prints. Each found binary is run " +
        `with its profile's version arguments, for at most ${VERSION_TIMEOUT_SECONDS} s.`,
    })
    .addFlag("--no-version", "run no binary; the version is not shown");

  harness
    .addParser("configure", {
      help: "write a registered harness's export settings and install its activity hooks",
      description:
        "Write a registered harness's export settings into its own config " +
        "files, pointing it at [signoz] otlp_endpoint (on an additional machine, at the " +
        "host's collector, [machine] export_endpoint), then install its activity hooks " +
        "(Claude Code settings hooks, the omp plugin) from this package. Only the " +
        "profile's managed keys and this tool's own hook entries change; each changed " +
        "file is first backed up beside it, and a second run changes nothing. A TOML " +
        "table that cannot be edited line by line (sub-tables, dotted keys, or a value " +
        "across lines) is rewritten as one table of inline values: its comments move " +
        "above the key each described, and the file's notes in the output say so.",
    })
    .addPositional("key", {
      help: "a profile key, registry harness key, or service name",
    })
    .addFlag("--dry-run", "report the changes, write nothing")
    .addFlag(
      "--prompt-export",
      "also write the opt-in prompt-export settings (prompt text for labels)",
    )
    .addFlag(
      "--force",
      "rewrite a setting that already reaches the collector over the other transport",
    )
    .addExtendOption("--root", {
      defaultValue: [],
      metavar: "PATH",
      help: "an extra config directory, such as another Codex home",
    });

  harness
    .addParser("remove-hooks", {
      help: "take a harness's activity hooks out, keeping its export settings",
    })
    .addPositional("key", {
      help: "a profile key, registry harness key, or service name",
    })
    .addFlag("--dry-run", "report the changes, write nothing")
    .addExtendOption("--root", {
      defaultValue: [],
      metavar: "PATH",
      help: "an extra config directory `harness configure --root` wrote hooks into",
    });

  harness
    .addParser("impact", {
      help: "preview the signals enabling a producer would hide (read-only)",
    })
    .addPositional("profile", {
      help: "a profile key, registry harness key, service name, or profile file",
    });
}

/** Execute a parsed `agent-introspection harness ...` command. */
export function harnessCommand(
  args: ParsedArgs,
  ctx: CliContext = defaultCliContext(),
): Record<string, unknown> {
  const config = appConfig(args);
  const sub = strArg(args, "harness_command");
  if (sub === "list") {
    return harnessList(config.harnessesEnabled, {
      versions: !boolArg(args, "no_version"),
      version: ctx.machine.version,
    }) as unknown as Record<string, unknown>;
  }
  if (sub === "impact") {
    return harnessImpact(
      strArg(args, "profile"),
      config.harnessesEnabled,
    ) as unknown as Record<string, unknown>;
  }
  if (sub === "remove-hooks") {
    return removeHooks(strArg(args, "key"), {
      dryRun: boolArg(args, "dry_run"),
      roots: strListArg(args, "root"),
      omp: ctx.omp,
      home: ctx.home,
      env: ctx.env,
    }) as unknown as Record<string, unknown>;
  }
  if (sub === "configure") {
    return configure(strArg(args, "key"), collectorEndpoint(config), {
      dryRun: boolArg(args, "dry_run"),
      promptExport: boolArg(args, "prompt_export"),
      force: boolArg(args, "force"),
      roots: strListArg(args, "root"),
      configPath: optStrArg(args, "config"),
      omp: ctx.omp,
      home: ctx.home,
      env: ctx.env,
    }) as unknown as Record<string, unknown>;
  }
  throw new CliValidationError(`unknown harness subcommand: '${sub}'`);
}
