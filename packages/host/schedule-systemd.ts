/**
 * Linux systemd user timer backend for scheduled facts sync installation, removal, and status.
 * Ported from `src/agent_introspection/host/schedule.py`.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { backupPath, type SchedulerHost } from "./schedule-host";
import {
  INTERVAL_SECONDS,
  serviceFile,
  serviceUnit,
  TIMER_NAME,
  timerFile,
  timerUnit,
} from "./schedule-units";

interface TimerState {
  readonly enabled: boolean;
  readonly active: boolean;
}

const SYSTEMD_START: ReadonlyArray<readonly string[]> = [
  ["daemon-reload"],
  ["enable", "--now", TIMER_NAME],
];

function unlinkIfExists(filePath: string): void {
  if (existsSync(filePath)) unlinkSync(filePath);
}

function systemctlFailure(
  host: SchedulerHost,
  commands: ReadonlyArray<readonly string[]>,
): string | null {
  for (const command of commands) {
    const result = host.systemctl(...command);
    if (result.returncode !== 0) {
      return (
        result.stderr.trim() || `systemctl --user ${command.join(" ")} failed`
      );
    }
  }
  return null;
}

function lingering(host: SchedulerHost): boolean {
  let user = host.user;
  if (!user) {
    try {
      user = userInfo().username;
    } catch {
      return false;
    }
  }
  return existsSync(join(host.lingerDirectory, user));
}

function timerState(timerPath: string, host: SchedulerHost): TimerState {
  const name = basename(timerPath);
  return {
    enabled: host.systemctl("is-enabled", name).stdout.trim() === "enabled",
    active: host.systemctl("is-active", name).returncode === 0,
  };
}

function restoreSystemdUnits(
  previous: ReadonlyMap<string, Buffer>,
  state: TimerState | null,
  message: string,
  host: SchedulerHost,
): never {
  if (state === null) host.systemctl("disable", "--now", TIMER_NAME);
  for (const filePath of [serviceFile(host.home), timerFile(host.home)]) {
    const saved = previous.get(filePath);
    if (saved !== undefined) writeFileSync(filePath, saved);
    else unlinkIfExists(filePath);
  }
  if (state === null) {
    host.systemctl("daemon-reload");
    throw new Error(message);
  }
  const restoreCommands: ReadonlyArray<readonly string[]> = [
    ["daemon-reload"],
    [state.enabled ? "enable" : "disable", TIMER_NAME],
    [state.active ? "start" : "stop", TIMER_NAME],
  ];
  const detail = systemctlFailure(host, restoreCommands);
  if (detail !== null) {
    throw new Error(
      `new job failed to start (${message}) and the previous job could not be ` +
        `restarted (${detail}); the schedule is stopped`,
    );
  }
  if (!state.active) {
    throw new Error(
      `${message}; ${TIMER_NAME} is back in place, not active, as it was`,
    );
  }
  throw new Error(`${message}; ${TIMER_NAME} is back in place and active`);
}

export function installSystemd(
  executable: string | readonly string[],
  pathDirs: Iterable<string>,
  config: string | null,
  host: SchedulerHost,
): Record<string, unknown> {
  const service = serviceFile(host.home);
  const timer = timerFile(host.home);
  mkdirSync(dirname(service), { recursive: true });
  const units = new Map<string, string>([
    [service, serviceUnit(executable, pathDirs, config)],
    [timer, timerUnit()],
  ]);
  const previous = new Map<string, Buffer>();
  for (const filePath of units.keys()) {
    if (existsSync(filePath)) previous.set(filePath, readFileSync(filePath));
  }
  const state = previous.has(timer) ? timerState(timer, host) : null;
  const backups: string[] = [];
  for (const filePath of previous.keys()) {
    const dest = backupPath(filePath, host.home);
    copyFileSync(filePath, dest);
    backups.push(dest);
  }
  for (const [filePath, text] of units.entries()) {
    writeFileSync(filePath, text, "utf8");
  }
  const failure = systemctlFailure(host, SYSTEMD_START);
  if (failure !== null) restoreSystemdUnits(previous, state, failure, host);
  return {
    installed: true,
    scheduler: "systemd",
    unit: TIMER_NAME,
    interval_seconds: INTERVAL_SECONDS,
    backups,
    linger: lingering(host),
  };
}

export function removeSystemd(host: SchedulerHost): Record<string, unknown> {
  const service = serviceFile(host.home);
  const timer = timerFile(host.home);
  const before = timerState(timer, host);
  const stopped = host.systemctl("disable", "--now", TIMER_NAME);
  if (stopped.returncode !== 0 && (before.enabled || before.active)) {
    const detail = stopped.stderr.trim() || "systemctl disable failed";
    throw new Error(
      `could not stop the timer ${TIMER_NAME}: ${detail}; it is still scheduled, ` +
        "its units unchanged",
    );
  }
  const existed = existsSync(service) || existsSync(timer);
  unlinkIfExists(service);
  unlinkIfExists(timer);
  host.systemctl("daemon-reload");
  return { removed: existed, scheduler: "systemd", unit: TIMER_NAME };
}

export function systemdStatus(host: SchedulerHost): Record<string, unknown> {
  const service = serviceFile(host.home);
  const timer = timerFile(host.home);
  const state = timerState(timer, host);
  return {
    scheduler: "systemd",
    unit: basename(timer),
    installed: existsSync(service) && existsSync(timer),
    enabled: state.enabled,
    loaded: state.active,
    linger: lingering(host),
  };
}
