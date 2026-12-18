/**
 * macOS launchd backend for scheduled facts sync installation, removal, and status.
 * Ported from `src/agent_introspection/host/schedule.py`.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname } from "node:path";
import {
  backupPath,
  launchdDomain,
  launchdLoaded,
  type SchedulerHost,
} from "./schedule-host";
import {
  INTERVAL_SECONDS,
  LABEL,
  launchdLogFile,
  LEGACY_LABEL,
  legacyPlistFile,
  plist,
  plistFile,
} from "./schedule-units";

export interface RetiredJobReport {
  readonly label: string;
  readonly unloaded: boolean;
  readonly backup: string | null;
}

interface RetiredJob {
  readonly unloaded: boolean;
  readonly backup: string | null;
}

interface ReplacedJob {
  readonly plist: Buffer;
  readonly loaded: boolean;
}

function retiredReport(job: RetiredJob): RetiredJobReport {
  return { label: LEGACY_LABEL, unloaded: job.unloaded, backup: job.backup };
}

function moveFile(src: string, dst: string): void {
  try {
    renameSync(src, dst);
  } catch {
    copyFileSync(src, dst);
    unlinkSync(src);
  }
}

function unlinkIfExists(filePath: string): void {
  if (existsSync(filePath)) unlinkSync(filePath);
}

function bootout(
  domain: string,
  label: string,
  host: SchedulerHost,
  loaded: boolean,
): string | null {
  const stopped = host.launchctl("bootout", `${domain}/${label}`);
  if (loaded && stopped.returncode !== 0) {
    return stopped.stderr.trim() || "launchctl bootout failed";
  }
  return null;
}

function retireLegacyJob(
  domain: string,
  host: SchedulerHost,
): RetiredJob | null {
  const legacy = legacyPlistFile(host.home);
  const loaded = launchdLoaded(LEGACY_LABEL, host);
  if (!loaded && !existsSync(legacy)) return null;
  const detail = bootout(domain, LEGACY_LABEL, host, loaded);
  if (detail !== null) {
    throw new Error(`could not stop the legacy job ${LEGACY_LABEL}: ${detail}`);
  }
  let backup: string | null = null;
  if (existsSync(legacy)) {
    backup = backupPath(legacy, host.home);
    moveFile(legacy, backup);
  }
  return { unloaded: loaded, backup };
}

function stillRunningMessage(
  detail: string,
  retired: RetiredJob | null,
): string {
  const message = `could not stop the job ${LABEL}: ${detail}; it is still loaded, its plist unchanged`;
  if (retired === null) return message;
  const moved =
    retired.backup !== null ? `, its plist moved to ${retired.backup}` : "";
  return `${message}; the legacy job ${LEGACY_LABEL} was retired first${moved}`;
}

function restoreLaunchdJob(
  domain: string,
  previous: ReplacedJob | null,
  retired: RetiredJob | null,
  message: string,
  host: SchedulerHost,
): never {
  const job = plistFile(host.home);
  let restored: string | null = null;
  let shouldReload = true;
  if (previous !== null) {
    writeFileSync(job, previous.plist);
    restored = job;
    shouldReload = previous.loaded;
  } else {
    unlinkIfExists(job);
    if (retired !== null && retired.backup !== null) {
      const legacy = legacyPlistFile(host.home);
      moveFile(retired.backup, legacy);
      restored = legacy;
      shouldReload = retired.unloaded;
    }
  }
  if (restored === null) throw new Error(message);
  if (!shouldReload) {
    throw new Error(
      `${message}; ${basename(restored)} is back in place, not loaded, as it was`,
    );
  }
  const reloaded = host.launchctl("bootstrap", domain, restored);
  if (reloaded.returncode !== 0) {
    const detail = reloaded.stderr.trim() || "launchctl bootstrap failed";
    throw new Error(
      `new job failed to load (${message}) and the previous job could not be ` +
        `reloaded (${detail}); the schedule is stopped`,
    );
  }
  throw new Error(
    `${message}; ${basename(restored)} is back in place and loaded`,
  );
}

export function installLaunchd(
  executable: string | readonly string[],
  pathDirs: Iterable<string>,
  config: string | null,
  host: SchedulerHost,
): Record<string, unknown> {
  const job = plistFile(host.home);
  mkdirSync(dirname(job), { recursive: true });
  mkdirSync(dirname(launchdLogFile(host.home)), { recursive: true });
  const previous = existsSync(job) ? readFileSync(job) : null;
  const domain = launchdDomain(host);
  const retired = retireLegacyJob(domain, host);
  writeFileSync(job, plist(executable, pathDirs, config, host.home), "utf8");
  const wasLoaded = launchdLoaded(LABEL, host);
  const stopDetail = bootout(domain, LABEL, host, wasLoaded);
  if (stopDetail !== null) {
    if (previous === null) unlinkIfExists(job);
    else writeFileSync(job, previous);
    throw new Error(stillRunningMessage(stopDetail, retired));
  }
  const loaded = host.launchctl("bootstrap", domain, job);
  if (loaded.returncode !== 0) {
    const message = loaded.stderr.trim() || "launchctl bootstrap failed";
    const replaced =
      previous !== null ? { plist: previous, loaded: wasLoaded } : null;
    restoreLaunchdJob(domain, replaced, retired, message, host);
  }
  return {
    installed: true,
    scheduler: "launchd",
    label: LABEL,
    interval_seconds: INTERVAL_SECONDS,
    legacy: retired !== null ? retiredReport(retired) : null,
  };
}

export function removeLaunchd(host: SchedulerHost): Record<string, unknown> {
  const domain = launchdDomain(host);
  const detail = bootout(domain, LABEL, host, launchdLoaded(LABEL, host));
  if (detail !== null) throw new Error(stillRunningMessage(detail, null));
  const job = plistFile(host.home);
  const existed = existsSync(job);
  unlinkIfExists(job);
  const retired = retireLegacyJob(domain, host);
  return {
    removed: existed,
    scheduler: "launchd",
    label: LABEL,
    legacy: retired !== null ? retiredReport(retired) : null,
  };
}

export function launchdStatus(host: SchedulerHost): Record<string, unknown> {
  const legacyLoaded = launchdLoaded(LEGACY_LABEL, host);
  const legacyInstalled = existsSync(legacyPlistFile(host.home));
  return {
    scheduler: "launchd",
    label: LABEL,
    installed: existsSync(plistFile(host.home)),
    loaded: launchdLoaded(LABEL, host),
    legacy:
      legacyInstalled || legacyLoaded
        ? {
            label: LEGACY_LABEL,
            installed: legacyInstalled,
            loaded: legacyLoaded,
          }
        : null,
  };
}
