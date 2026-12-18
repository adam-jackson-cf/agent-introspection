/**
 * Launchd and systemd facts-sync scheduler entry points.
 * Ported from `src/agent_introspection/host/schedule.py`.
 */

import { loadConfig } from "../core/config";
import {
  installLaunchd,
  launchdStatus,
  removeLaunchd,
  type RetiredJobReport,
} from "./schedule-launchd";
import {
  installSystemd,
  removeSystemd,
  systemdStatus,
} from "./schedule-systemd";
import {
  check,
  platformScheduler,
  SYSTEM_HOST,
  type SchedulerHost,
} from "./schedule-host";
import { relaySpoolSummary } from "./telemetry-install-config";

export * from "./schedule-host";
export * from "./schedule-units";
export type { RetiredJobReport };

export function scheduleInstall(
  config?: string | null,
  host: SchedulerHost = SYSTEM_HOST,
): Record<string, unknown> {
  const loaded = loadConfig(config ?? undefined);
  const [scheduler, executable, pathDirs] = check(loaded, host);
  if (scheduler === "launchd") {
    return installLaunchd(executable, pathDirs, config ?? null, host);
  }
  return installSystemd(executable, pathDirs, config ?? null, host);
}

export function scheduleRemove(
  host: SchedulerHost = SYSTEM_HOST,
): Record<string, unknown> {
  if (platformScheduler(host) === "launchd") {
    return removeLaunchd(host);
  }
  return removeSystemd(host);
}

export function scheduleStatus(
  host: SchedulerHost = SYSTEM_HOST,
): Record<string, unknown> {
  const isLaunchd = platformScheduler(host) === "launchd";
  const current = isLaunchd ? launchdStatus(host) : systemdStatus(host);
  const spoolSummary = relaySpoolSummary(undefined, host.home);
  return {
    ...current,
    inbox_backlog: spoolSummary.pending,
    inbox_rejected: spoolSummary.rejected,
  };
}

export const install = scheduleInstall;
export const remove = scheduleRemove;
export const status = scheduleStatus;
