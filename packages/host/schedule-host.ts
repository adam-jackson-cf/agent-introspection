/**
 * SchedulerHost abstraction, command runners, and prerequisite checks for `schedule`.
 * Ported from `src/agent_introspection/host/schedule.py`.
 */

import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { requireHost, type AppConfig } from "../core/config";
import {
  backupsDir,
  LINGER,
  SCHEDULER_TIMEOUT_SECONDS,
  SCHEDULERS,
  SYSTEM_PATH,
} from "./schedule-units";
import {
  runCommandSync,
  whichBinary,
  type CommandResult,
} from "./telemetry-install-types";

export type SchedulerCommandResult = CommandResult;
export type SchedulerCommand = (...args: string[]) => SchedulerCommandResult;
export type ToolLocator = (name: string) => string | null;

export interface SchedulerHost {
  readonly platform: string;
  readonly executablePath: string;
  readonly lingerDirectory: string;
  readonly launchctl: SchedulerCommand;
  readonly systemctl: SchedulerCommand;
  readonly which: ToolLocator;
  readonly home?: string | undefined;
  readonly uid?: number | undefined;
  readonly user?: string | undefined;
}

export function runLaunchctl(...args: string[]): SchedulerCommandResult {
  return runCommandSync(
    ["launchctl", ...args],
    SCHEDULER_TIMEOUT_SECONDS * 1000,
  );
}

export function runSystemctl(...args: string[]): SchedulerCommandResult {
  return runCommandSync(
    ["systemctl", "--user", ...args],
    SCHEDULER_TIMEOUT_SECONDS * 1000,
  );
}

export const SYSTEM_HOST: SchedulerHost = {
  platform: process.platform,
  executablePath: process.execPath,
  lingerDirectory: LINGER,
  launchctl: runLaunchctl,
  systemctl: runSystemctl,
  which: (name: string) => whichBinary(name),
};

export function createSchedulerHost(
  overrides?: Partial<SchedulerHost>,
): SchedulerHost {
  return { ...SYSTEM_HOST, ...overrides };
}

export function platformScheduler(host: SchedulerHost): "launchd" | "systemd" {
  const scheduler = SCHEDULERS[host.platform];
  if (scheduler === undefined) {
    throw new Error(
      "facts schedule supports macOS (launchd) and Linux (systemd user units), " +
        `not ${host.platform}`,
    );
  }
  return scheduler;
}

function toolDirectory(name: string, host: SchedulerHost): string {
  const found = host.which(name);
  if (found === null) {
    throw new Error(`${name} not found on PATH`);
  }
  return dirname(found);
}

export function jobPath(config: AppConfig, host: SchedulerHost): string[] {
  const { signoz } = config;
  const required: string[] = [];
  if (signoz.clickhousePasswordEnv !== null) {
    throw new Error(
      "the scheduled job cannot receive signoz.clickhouse_password_env; " +
        "use signoz.clickhouse_password_command for a scheduled sync",
    );
  }
  if (signoz.clickhousePasswordCommand !== null) {
    const cmd = signoz.clickhousePasswordCommand[0];
    if (cmd) required.push(cmd);
  }
  if (config.labelsTypesafeKeyCommand !== null) {
    const cmd = config.labelsTypesafeKeyCommand[0];
    if (cmd) required.push(cmd);
  }
  return required.map((name) => toolDirectory(name, host));
}

export function check(
  loaded: AppConfig,
  host: SchedulerHost,
): readonly ["launchd" | "systemd", string, readonly string[]] {
  const scheduler = platformScheduler(host);
  requireHost(loaded, "the scheduled `facts sync` needs SigNoz's ClickHouse");
  const executable = join(dirname(host.executablePath), "agent-introspection");
  if (!existsSync(executable)) {
    throw new Error(
      `${executable} not found; cannot schedule a missing executable`,
    );
  }
  return [scheduler, executable, [...jobPath(loaded, host), ...SYSTEM_PATH]];
}

export function launchdDomain(host?: SchedulerHost): string {
  const uid = host?.uid ?? (process.getuid ? process.getuid() : 0);
  return `gui/${uid}`;
}

export function launchdLoaded(label: string, host: SchedulerHost): boolean {
  return host.launchctl("list", label).returncode === 0;
}

function formatCompactUtcStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

export function backupPath(
  filePath: string,
  home?: string,
  now?: Date,
): string {
  const backups = backupsDir(home);
  mkdirSync(backups, { recursive: true });
  return join(
    backups,
    `${basename(filePath)}.bak-${formatCompactUtcStamp(now ?? new Date())}`,
  );
}
