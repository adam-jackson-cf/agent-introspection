/**
 * CLI parser and dispatcher for `agent-introspection doctor`.
 *
 * Parity port of `src/agent_introspection/cli/doctor.py`.
 */

import { redactErrorText } from "../core/egress";
import { defaultProbes, report as runDoctorReport } from "../host/doctor";
import { doctorLines } from "../host/report-summary";
import {
  boolArg,
  optStrArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";
import { defaultCliContext, type CliContext } from "./context";

/** Register `doctor` subcommand on the root CLI parser. */
export function addDoctorParser(commands: SubparsersBuilder): void {
  commands
    .addParser("doctor", {
      help:
        "read-only checks of SigNoz, the collector, each enabled harness, the spool, " +
        "the schedule, prompt labels, and the dashboard",
      description:
        "Run read-only checks of SigNoz, the collector, each enabled harness, the " +
        "spool, the schedule, prompt labels, and the dashboard. The JSON report goes to " +
        "stdout; a summary of every check that is not a pass, with its fix, goes to stderr.",
    })
    .addFlag(
      "--live",
      "also POST an empty OTLP/HTTP logs request to the hooks endpoint (stores nothing)",
    )
    .addFlag(
      "--drift",
      "also compare each enabled producer's telemetry with its saved fingerprint",
    );
}

/** Execute a parsed `agent-introspection doctor` command. */
export async function doctorCommand(
  args: ParsedArgs,
  ctx: CliContext = defaultCliContext(),
): Promise<Record<string, unknown>> {
  const report = await runDoctorReport(
    {
      configPath: optStrArg(args, "config"),
      live: boolArg(args, "live"),
      drift: boolArg(args, "drift"),
    },
    defaultProbes(ctx.scheduler, ctx.machine),
  );
  const record = report as unknown as Record<string, unknown>;
  for (const line of doctorLines(record)) {
    ctx.diagnostic(redactErrorText(line));
  }
  return record;
}
