/**
 * CLI parsers and dispatchers for `agent-introspection relay` and `gateway`.
 *
 * Parity port of `src/agent_introspection/cli/telemetry.py`.
 */

import { homedir } from "node:os";
import { collectorEndpoint, loadConfig } from "../core/config";
import {
  DEFAULT_GATEWAY_LISTEN,
  DEFAULT_PROXY_LISTEN,
  DEFAULT_SIGNOZ_UPSTREAM,
  installGatewayBundle,
  installRelay,
  relayDoctor,
  relayFlush,
  relayStatus,
  resolveInstallEndpointAndMode,
  serveGateway,
  type CommandRunner,
  type Locator,
  type OmpProgram,
} from "../host/telemetry-install";
import {
  CliValidationError,
  boolArg,
  optStrArg,
  strArg,
  strListArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";

export interface TelemetryContext {
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly locate?: Locator | undefined;
  readonly runner?: CommandRunner | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly platformName?: string | null | undefined;
}

const DEFAULT_RELAY_HARNESSES = ["claude-code", "agy"] as const;

/** Register `relay install|doctor|flush|status` subcommands on the root parser. */
export function addRelayParser(commands: SubparsersBuilder): void {
  const sub = commands
    .addParser("relay", {
      help: "install and inspect the zero-dep host telemetry relay (`relay.mjs`)",
    })
    .addSubparsers("relay_command", { required: true });

  const inst = sub.addParser("install", {
    help: "install relay.mjs, relay.toml, and harness hook wiring",
  });
  inst
    .addOption("--endpoint", {
      defaultValue: null,
      help: "Telemetry Gateway or SigNoz base URL",
    })
    .addOption("--mode", {
      choices: ["gateway", "direct_otlp"],
      defaultValue: null,
      help: "delivery mode (defaults to direct_otlp for :4318 collectors, gateway otherwise)",
    })
    .addFlag("--prompt-export")
    .addFlag("--proxy", "enable opt-in loopback OTLP scrubber")
    .addOption("--proxy-listen", { defaultValue: DEFAULT_PROXY_LISTEN })
    .addOption("--proxy-upstream", { defaultValue: "" })
    .addAppendOption("--harness", {
      dest: "harnesses",
      help: "harness to wire (repeatable: claude-code, agy, omp)",
    })
    .addFlag(
      "--no-activate",
      "write service files without invoking launchctl/systemctl",
    )
    .addFlag("--dry-run");

  sub
    .addParser("doctor", { help: "run relay.mjs self-diagnostics" })
    .addFlag("--offline");

  sub
    .addParser("flush", { help: "flush the local relay spool" })
    .addFlag("--heartbeat");

  sub.addParser("status", {
    help: "report pending and rejected relay spool counts (read-only)",
  });
}

/** Register `gateway install|serve` subcommands on the root parser. */
export function addGatewayParser(commands: SubparsersBuilder): void {
  const sub = commands
    .addParser("gateway", {
      help: "manage the central Telemetry Gateway service",
    })
    .addSubparsers("gateway_command", { required: true });

  sub
    .addParser("install", {
      help: "install gateway.mjs bundle for the Telemetry Gateway service",
    })
    .addFlag("--dry-run")
    .addFlag("--service", "install LaunchAgent/systemd unit")
    .addFlag(
      "--no-activate",
      "write service files without invoking launchctl/systemctl",
    )
    .addOption("--listen", { defaultValue: DEFAULT_GATEWAY_LISTEN })
    .addOption("--upstream", { defaultValue: DEFAULT_SIGNOZ_UPSTREAM })
    .addOption("--auth-token-file", { defaultValue: null })
    .addFlag(
      "--disable-auth",
      "explicitly omit --auth-token-file even when a managed token file exists",
    );

  sub
    .addParser("serve", {
      help: "run the Telemetry Gateway service in the foreground",
    })
    .addOption("--listen", { defaultValue: DEFAULT_GATEWAY_LISTEN })
    .addOption("--upstream", { defaultValue: DEFAULT_SIGNOZ_UPSTREAM })
    .addFlag("--no-prompt-export")
    .addFlag("--no-canonical-v1");
}

function runRelayInstall(
  args: ParsedArgs,
  home: string,
  ctx: TelemetryContext,
): Record<string, unknown> {
  const cfgPath = optStrArg(args, "config");
  const appCfg = loadConfig(cfgPath ?? undefined);
  const [endpoint, mode] = resolveInstallEndpointAndMode(
    optStrArg(args, "endpoint"),
    optStrArg(args, "mode"),
    collectorEndpoint(appCfg),
  );
  const selected = strListArg(args, "harnesses");
  const harnesses = selected.length > 0 ? selected : DEFAULT_RELAY_HARNESSES;
  const result = installRelay(
    {
      home,
      endpoint,
      mode,
      promptExport: boolArg(args, "prompt_export"),
      proxyEnabled: boolArg(args, "proxy"),
      proxyListen: strArg(args, "proxy_listen", DEFAULT_PROXY_LISTEN),
      proxyUpstream: strArg(args, "proxy_upstream"),
      activateService: !boolArg(args, "no_activate"),
      dryRun: boolArg(args, "dry_run"),
    },
    {
      harnesses,
      locate: ctx.locate,
      platformName: ctx.platformName,
      env: ctx.env,
      omp: ctx.omp,
      runner: ctx.runner,
    },
  );
  return result as unknown as Record<string, unknown>;
}

function runMissingRelayAsValidation(
  fn: () => Record<string, unknown>,
): Record<string, unknown> {
  try {
    return fn();
  } catch (error) {
    if (error instanceof Error && error.message.includes("is not installed")) {
      throw new CliValidationError(error.message, { cause: error });
    }
    throw error;
  }
}

/** Execute a parsed `agent-introspection relay ...` command. */
export function relayCommand(
  args: ParsedArgs,
  ctx: TelemetryContext = {},
): Record<string, unknown> {
  const home = ctx.home ?? homedir();
  const sub = strArg(args, "relay_command");
  if (sub === "install") {
    return runRelayInstall(args, home, ctx);
  }
  if (sub === "doctor") {
    return runMissingRelayAsValidation(() =>
      relayDoctor(home, {
        offline: boolArg(args, "offline"),
        locate: ctx.locate,
        runner: ctx.runner,
      }),
    );
  }
  if (sub === "flush") {
    return runMissingRelayAsValidation(() =>
      relayFlush(home, {
        heartbeat: boolArg(args, "heartbeat"),
        locate: ctx.locate,
        runner: ctx.runner,
      }),
    );
  }
  if (sub === "status") {
    return relayStatus({ home, env: ctx.env }) as unknown as Record<
      string,
      unknown
    >;
  }
  throw new CliValidationError(`unsupported relay subcommand: ${sub}`);
}

/** Execute a parsed `agent-introspection gateway ...` command. */
export function gatewayCommand(
  args: ParsedArgs,
  ctx: TelemetryContext = {},
): Record<string, unknown> {
  const home = ctx.home ?? homedir();
  const sub = strArg(args, "gateway_command");
  if (sub === "install") {
    const result = installGatewayBundle(home, {
      options: {
        home,
        dryRun: boolArg(args, "dry_run"),
        installService: boolArg(args, "service"),
        activateService: !boolArg(args, "no_activate"),
        listen: strArg(args, "listen", DEFAULT_GATEWAY_LISTEN),
        upstream: strArg(args, "upstream", DEFAULT_SIGNOZ_UPSTREAM),
        authTokenFile: optStrArg(args, "auth_token_file"),
        disableAuth: boolArg(args, "disable_auth"),
        platformName: ctx.platformName,
        env: ctx.env,
      },
      locate: ctx.locate,
      runner: ctx.runner,
    });
    return result as unknown as Record<string, unknown>;
  }
  if (sub === "serve") {
    const result = serveGateway(home, {
      listen: strArg(args, "listen", DEFAULT_GATEWAY_LISTEN),
      upstream: strArg(args, "upstream", DEFAULT_SIGNOZ_UPSTREAM),
      noPromptExport: boolArg(args, "no_prompt_export"),
      noCanonicalV1: boolArg(args, "no_canonical_v1"),
      configPath: optStrArg(args, "config") ?? "",
      locate: ctx.locate,
      runner: ctx.runner,
    });
    return result as unknown as Record<string, unknown>;
  }
  throw new CliValidationError(`unsupported gateway subcommand: ${sub}`);
}
