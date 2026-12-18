/**
 * Onboarding CLI subcommand registration and handler registry.
 *
 * Parity port of `src/agent_introspection/cli/onboarding.py`.
 */

import {
  install as installDashboardService,
  remove as removeDashboardService,
  status as statusDashboardService,
} from "../host/dashboard-service";
import type { ParsedArgs, SubparsersBuilder } from "./args";
import type { CliContext, Handler } from "./context";
import {
  addDashboardParser,
  dashboardCommand,
  type DashboardHttpResponse,
  type DashboardOpener,
  type DashboardServiceOps,
} from "./dashboard-query";
import { addDoctorParser, doctorCommand } from "./doctor";
import { addHarnessParser, harnessCommand } from "./harness";
import { addProducersParser, producersCommand } from "./producers";
import { addSetupParser, setupCommand } from "./setup";
import { addSignozParser, signozCommand } from "./signoz";
import { addSkillsParser, skillsCommand } from "./skills";

function buildDashboardServiceOps(ctx: CliContext): DashboardServiceOps {
  return {
    install: async (config, repoPath, configPath) =>
      (await installDashboardService(config, repoPath, {
        configPath,
        host: ctx.scheduler,
        env: ctx.env,
      })) as unknown as Record<string, unknown>,
    status: async (options) =>
      (await statusDashboardService(ctx.scheduler, {
        port: options.port,
        configPath: options.configPath,
      })) as unknown as Record<string, unknown>,
    remove: () =>
      removeDashboardService(ctx.scheduler) as unknown as Record<
        string,
        unknown
      >,
  };
}

function resolveDashboardOpener(ctx: CliContext): DashboardOpener | undefined {
  const opener = ctx.machine.dashboardOpen;
  if (!opener) return undefined;
  return async (url: string, timeoutSeconds: number) =>
    (await opener(url, timeoutSeconds)) as DashboardHttpResponse;
}

function runDashboard(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<Record<string, unknown>> {
  return dashboardCommand(args, {
    opener: resolveDashboardOpener(ctx),
    serviceOps: buildDashboardServiceOps(ctx),
    env: ctx.env,
  });
}

export const ONBOARDING_HANDLERS: Readonly<Record<string, Handler>> = {
  signoz: (args, ctx) => signozCommand(args, { signoz: ctx.machine.signoz }),
  producers: (args, ctx) =>
    producersCommand(args, {
      clickhouse: ctx.machine.clickhouse,
      diagnostic: ctx.diagnostic,
    }),
  harness: (args, ctx) => harnessCommand(args, ctx),
  dashboard: runDashboard,
  doctor: (args, ctx) => doctorCommand(args, ctx),
  setup: (args, ctx) => setupCommand(args, ctx),
  skills: (args, ctx) => skillsCommand(args, ctx),
};

/** Register all onboarding subcommand parsers on the root CLI parser. */
export function addOnboardingParsers(commands: SubparsersBuilder): void {
  addSignozParser(commands);
  addProducersParser(commands);
  addHarnessParser(commands);
  addDashboardParser(commands);
  addDoctorParser(commands);
  addSetupParser(commands);
  addSkillsParser(commands);
}
