/**
 * Individual step executors for `setup`: SigNoz preflight, facts store
 * install/backfill, harness configuration, schedule, dashboard, and doctor.
 * Ported from `src/agent_introspection/host/setup.py`.
 */

import { dirname } from "node:path";
import { collectorEndpoint, type AppConfig } from "../core/config";
import { backfill, install as installFacts, runner } from "../facts/store";
import {
  build as buildDashboard,
  check as checkDashboard,
  install as installDashboard,
  isCheckoutDir,
  manualStartCommand,
  prepareBuild,
  resolveDashboardRuntime,
} from "./dashboard-service";
import { defaultProbes, httpGet, report as doctorReport } from "./doctor";
import { configure, profileKeys } from "./harness-config";
import { report as preflightReport } from "./preflight";
import { check as checkSchedule, scheduleInstall } from "./schedule";
import {
  SetupError,
  type NormalizedSetupOptions,
  type Progress,
} from "./setup-types";

const NO_SCHEDULER_BUS = [
  "failed to connect to bus",
  "system has not been booted with systemd",
  "no medium found",
  "not found",
] as const;

export async function signozStep(
  config: AppConfig,
  options: NormalizedSetupOptions,
): Promise<Record<string, unknown>> {
  const result = await preflightReport(
    () => config,
    (cfg) => runner(cfg, options.machine.clickhouse),
  );
  if (!result.passed) {
    const failing = result.checks
      .filter((item) => item.status === "fail")
      .map((item) => `${item.name}: ${item.detail}`);
    throw new SetupError("signoz", failing.join("; "));
  }
  return { passed: true };
}

export async function factsStep(
  config: AppConfig,
  options: NormalizedSetupOptions,
  progress: Progress,
): Promise<Record<string, unknown>> {
  if (options.dryRun) {
    return {
      planned: [
        "facts install",
        `facts backfill --days ${options.backfillDays}`,
      ],
    };
  }
  const run = runner(config, options.machine.clickhouse);
  const installed = await installFacts(run, {
    enabled: config.harnessesEnabled,
  });
  const backfilled = await backfill(run, {
    days: options.backfillDays,
    progress,
  });
  return { install: installed, backfill: backfilled };
}

export function harnessesStep(
  config: AppConfig,
  options: NormalizedSetupOptions,
): Record<string, unknown> {
  const endpoint = collectorEndpoint(config);
  const configureOpts = {
    dryRun: options.dryRun,
    promptExport: options.promptExport,
    configPath: options.configPath,
    omp: options.omp,
    home: options.home ?? options.scheduler.home,
    env: options.env,
  };
  const out: Record<string, unknown> = {};
  for (const key of profileKeys(config.harnessesEnabled)) {
    out[key] = configure(key, endpoint, configureOpts);
  }
  return out;
}

export function scheduleStep(
  config: AppConfig,
  options: NormalizedSetupOptions,
): Record<string, unknown> {
  if (!options.installSchedule) {
    return {
      skipped: "--no-schedule (ClickHouse refreshable views run on schedule)",
    };
  }
  if (options.dryRun) {
    checkSchedule(config, options.scheduler);
    return { planned: "facts schedule install" };
  }
  try {
    return scheduleInstall(options.configPath, options.scheduler);
  } catch (error) {
    const detail = (
      error instanceof Error ? error.message : String(error)
    ).toLowerCase();
    if (
      config.labelsTypesafeKeyCommand === null &&
      NO_SCHEDULER_BUS.some((marker) => detail.includes(marker))
    ) {
      return {
        skipped:
          "no active user scheduler bus; ClickHouse views refresh on schedule",
      };
    }
    throw error;
  }
}

export async function dashboardStep(
  config: AppConfig,
  options: NormalizedSetupOptions,
): Promise<Record<string, unknown>> {
  if (!options.dashboard) {
    return { skipped: "--no-dashboard" };
  }
  const dirOptions = {
    home: options.home ?? options.scheduler.home,
    env: options.env,
  };
  const { signoz } = config;
  if (
    signoz.clickhousePasswordCommand !== null ||
    signoz.clickhousePasswordEnv !== null
  ) {
    const [directory] = prepareBuild(
      config,
      options.repo,
      options.bun,
      dirOptions,
    );
    const [runtime, entry, needsBuild] = resolveDashboardRuntime(
      directory,
      options.bun,
    );
    const cmd = manualStartCommand(
      config,
      directory,
      options.configPath,
      entry,
    );
    const skipped = `a ClickHouse password: run the dashboard by hand (\`${cmd}\`)`;
    if (options.dryRun) {
      const planned = needsBuild
        ? `dashboard build (${directory})`
        : `dashboard pre-built (${directory})`;
      return { planned, skipped, command: cmd };
    }
    if (needsBuild) buildDashboard(directory, runtime, options.bun);
    return { built: needsBuild, directory, skipped, command: cmd };
  }
  const [, directory] = checkDashboard(
    config,
    options.repo,
    options.scheduler,
    options.bun,
    dirOptions,
  );
  if (options.dryRun) {
    const planned = isCheckoutDir(directory)
      ? `dashboard install --repo ${dirname(directory)}`
      : `dashboard install (${directory})`;
    return { planned };
  }
  return (await installDashboard(config, options.repo, {
    configPath: options.configPath,
    host: options.scheduler,
    program: options.bun,
    env: options.env,
    httpGet: (url) => httpGet(url, options.machine.network),
  })) as unknown as Record<string, unknown>;
}

export async function doctorStep(
  options: NormalizedSetupOptions,
): Promise<Record<string, unknown>> {
  const baseProbes = defaultProbes(options.scheduler, options.machine);
  const probes =
    options.home !== undefined || options.env !== undefined
      ? {
          ...baseProbes,
          harness: {
            ...baseProbes.harness,
            ...(options.home !== undefined ? { home: options.home } : {}),
            ...(options.env !== undefined ? { environ: options.env } : {}),
          },
        }
      : baseProbes;
  const checked = await doctorReport(
    { configPath: options.configPath },
    probes,
  );
  return {
    passed: checked.passed,
    summary: checked.summary,
    not_passing: checked.checks.filter(
      (item) => item.status === "fail" || item.status === "warn",
    ),
  };
}
