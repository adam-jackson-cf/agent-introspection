/**
 * End-to-end host setup orchestrator (`setup`).
 * Ported from `src/agent_introspection/host/setup.py`.
 */

import { writeConfig } from "./setup-config";
import {
  dashboardStep,
  doctorStep,
  factsStep,
  harnessesStep,
  scheduleStep,
  signozStep,
} from "./setup-steps";
import {
  DEFAULT_BACKFILL_DAYS,
  normalizeSetupOptions,
  SetupError,
  type NormalizedSetupOptions,
  type Progress,
  type SetupOptions,
  type SetupReport,
  type WriteConfigReport,
} from "./setup-types";

export {
  DEFAULT_BACKFILL_DAYS,
  SetupError,
  writeConfig,
  type NormalizedSetupOptions,
  type Progress,
  type SetupOptions,
  type SetupReport,
  type WriteConfigReport,
};

const STEP_DOING: Readonly<Record<string, string>> = {
  config: "writing the config",
  signoz: "checking SigNoz",
  facts: "installing the facts store and backfilling",
  harnesses: "configuring the harnesses",
  schedule: "scheduling the sync",
  dashboard: "building and starting the dashboard",
  doctor: "running doctor",
};

function silent(_line: string): void {
  // Default no-op progress callback.
}

function monotonicSeconds(): number {
  return Number(process.hrtime.bigint()) / 1e9;
}

async function announced<T>(
  name: string,
  execute: () => T | Promise<T>,
  progress: Progress,
  dryRun: boolean,
): Promise<T> {
  let doing = STEP_DOING[name] ?? name;
  if (name === "facts" && !dryRun) {
    doing += " (a long backfill can take minutes; progress follows)";
  }
  progress(`setup: ${name}: ${doing}...`);
  const started = monotonicSeconds();
  let outcome = "failed";
  try {
    const result = await execute();
    outcome = "done";
    return result;
  } finally {
    const elapsed = (monotonicSeconds() - started).toFixed(1);
    progress(`setup: ${name}: ${outcome} in ${elapsed}s`);
  }
}

async function guardedStep(
  name: string,
  execute: () => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof SetupError) throw error;
    const typeName =
      error instanceof Error && error.name ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    throw new SetupError(name, `${typeName}: ${message}`);
  }
}

/** Run the full idempotent host setup sequence (or dry-run preview). */
export async function run(
  rawOptions: SetupOptions = {},
  progress: Progress = silent,
): Promise<SetupReport> {
  const options = normalizeSetupOptions(rawOptions);
  const steps: Record<string, unknown> = {};
  const runStep = async (
    name: string,
    produce: () => Record<string, unknown> | Promise<Record<string, unknown>>,
  ): Promise<void> => {
    steps[name] = await announced(
      name,
      () => guardedStep(name, produce),
      progress,
      options.dryRun,
    );
  };

  try {
    const [config, configReport] = await announced(
      "config",
      () => writeConfig(options),
      progress,
      options.dryRun,
    );
    steps["config"] = configReport;
    await runStep("signoz", () => signozStep(config, options));
    await runStep("facts", () => factsStep(config, options, progress));
    await runStep("harnesses", () => harnessesStep(config, options));
    await runStep("schedule", () => scheduleStep(config, options));
    await runStep("dashboard", () => dashboardStep(config, options));
  } catch (error) {
    if (error instanceof SetupError) {
      return {
        dry_run: options.dryRun,
        passed: false,
        stopped_at: error.step,
        error: error.message,
        steps,
      };
    }
    throw error;
  }

  if (options.dryRun) {
    return { dry_run: true, passed: true, steps };
  }
  const checked = await announced(
    "doctor",
    () => doctorStep(options),
    progress,
    false,
  );
  return {
    dry_run: options.dryRun,
    passed: Boolean(checked["passed"]),
    steps,
    doctor: checked,
  };
}

/** Alias for `run()` matching the CLI subcommand name. */
export const setup = run;
