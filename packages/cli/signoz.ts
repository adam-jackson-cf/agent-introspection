/**
 * CLI parser and dispatcher for `agent-introspection signoz detect`.
 *
 * Parity port of `src/agent_introspection/cli/signoz.py`.
 */

import { SYSTEM_DETECT, detect, type DetectAccess } from "../host/signoz";
import {
  CliValidationError,
  optStrArg,
  strArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";

export interface SignozContext {
  readonly signoz?: DetectAccess | undefined;
}

/** Register `signoz detect` subcommands on the root CLI parser. */
export function addSignozParser(commands: SubparsersBuilder): void {
  const signoz = commands
    .addParser("signoz", {
      help: "inspect the SigNoz on this machine; never changes it",
    })
    .addSubparsers("signoz_command", { required: true });

  signoz
    .addParser("detect", {
      help: "find SigNoz and ClickHouse containers and local ports 4317, 4318, 8123, 8080",
    })
    .addOption("--clickhouse-url", {
      defaultValue: null,
      help: "check a ClickHouse HTTP interface here instead of 127.0.0.1:8123",
    })
    .addOption("--otlp-endpoint", {
      defaultValue: null,
      help: "check an OTLP/HTTP collector endpoint here",
    });
}

/** Execute a parsed `agent-introspection signoz ...` command. */
export async function signozCommand(
  args: ParsedArgs,
  ctx: SignozContext = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "signoz_command");
  if (sub === "detect") {
    const report = await detect(
      optStrArg(args, "clickhouse_url"),
      optStrArg(args, "otlp_endpoint"),
      ctx.signoz ?? SYSTEM_DETECT,
    );
    return report as unknown as Record<string, unknown>;
  }
  throw new CliValidationError(`unknown signoz subcommand: '${sub}'`);
}
