/**
 * Dashboard service installer, remover, and readiness status checker.
 * Ported from `src/agent_introspection/host/dashboard_service.py`.
 */

import { existsSync, unlinkSync } from "node:fs";
import { basename } from "node:path";
import {
  ConfigurationError,
  DEFAULT_DASHBOARD_PORT,
  loadConfig,
  requireHost,
  type AppConfig,
} from "../core/config";
import {
  checkHttpReadiness,
  dashboardDirectory,
  LABEL,
  localHttpGet,
  logFile,
  plistFile,
  resolveDashboardRuntime,
  serviceFile,
  SYSTEM_BUN,
  waitHttpReady,
  type BunProgram,
  type DashboardDirectoryOptions,
  type HttpGet,
  type ReadinessResult,
} from "./dashboard-service-probe";
import {
  build,
  plist,
  serviceUnit,
  startLaunchd,
  startSystemd,
} from "./dashboard-service-units";
import {
  launchdDomain,
  launchdLoaded,
  platformScheduler,
  SYSTEM_HOST,
  type SchedulerHost,
} from "./schedule-host";
import { SCHEDULERS } from "./schedule-units";

export * from "./dashboard-service-probe";
export { build, plist, serviceUnit } from "./dashboard-service-units";

export interface DashboardInstallOptions {
  readonly configPath?: string | null | undefined;
  readonly host?: SchedulerHost | undefined;
  readonly program?: BunProgram | undefined;
  readonly httpGet?: HttpGet | undefined;
  readonly readyTimeout?: number | undefined;
  readonly sleep?: ((seconds: number) => Promise<void> | void) | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface DashboardInstallResult {
  readonly installed: true;
  readonly ready: true;
  readonly scheduler: "launchd" | "systemd";
  readonly directory: string;
  readonly url: string;
}

export interface DashboardRemoveResult {
  readonly removed: boolean;
  readonly scheduler: "launchd" | "systemd";
}

export interface DashboardStatusOptions {
  readonly port?: number | null | undefined;
  readonly configPath?: string | null | undefined;
  readonly httpGet?: HttpGet | undefined;
}

export interface DashboardStatusResult {
  readonly scheduler: "launchd" | "systemd" | null;
  readonly installed: boolean;
  readonly loaded: boolean;
  readonly ready: boolean;
  readonly readiness: ReadinessResult | null;
}

function requireNoPassword(config: AppConfig): void {
  const { signoz } = config;
  if (
    signoz.clickhousePasswordCommand !== null ||
    signoz.clickhousePasswordEnv !== null
  ) {
    throw new Error(
      "the dashboard service cannot run a ClickHouse password command; run the " +
        "dashboard by hand (`bun run --cwd dashboard start`) with " +
        "INTROSPECTION_CLICKHOUSE_USER and INTROSPECTION_CLICKHOUSE_PASSWORD set",
    );
  }
}

export function prepareBuild(
  config: AppConfig,
  repo: string | null | undefined,
  program: BunProgram,
  dirOptions?: DashboardDirectoryOptions,
): readonly [string, string] {
  requireHost(config, "the dashboard reads the host's ClickHouse");
  const directory = dashboardDirectory(repo, dirOptions);
  const [runtime] = resolveDashboardRuntime(directory, program);
  return [directory, runtime];
}

export function check(
  config: AppConfig,
  repo: string | null | undefined,
  host: SchedulerHost,
  program: BunProgram,
  dirOptions?: DashboardDirectoryOptions,
): readonly ["launchd" | "systemd", string, string] {
  const [directory, bun] = prepareBuild(config, repo, program, {
    home: host.home,
    ...dirOptions,
  });
  requireNoPassword(config);
  return [platformScheduler(host), directory, bun];
}

function startDashboardService(
  scheduler: "launchd" | "systemd",
  config: AppConfig,
  directory: string,
  params: {
    readonly runtime: string;
    readonly entry: string;
    readonly configPath: string | null;
    readonly host: SchedulerHost;
  },
): void {
  const { runtime, entry, configPath, host } = params;
  if (scheduler === "launchd") {
    startLaunchd(
      plist(config, directory, runtime, configPath, { entry, home: host.home }),
      host,
    );
    return;
  }
  startSystemd(
    serviceUnit(config, directory, runtime, configPath, { entry }),
    host,
  );
}

function normalizeInstallOptions(options: DashboardInstallOptions = {}) {
  return {
    host: options.host ?? SYSTEM_HOST,
    program: options.program ?? SYSTEM_BUN,
    configPath: options.configPath ?? null,
    httpGet: options.httpGet,
    readyTimeout: options.readyTimeout,
    sleep: options.sleep,
    env: options.env,
  };
}

export async function install(
  config: AppConfig,
  repo: string | null = null,
  options?: DashboardInstallOptions,
): Promise<DashboardInstallResult> {
  const opts = normalizeInstallOptions(options);
  const [scheduler, directory] = check(config, repo, opts.host, opts.program, {
    home: opts.host.home,
    env: opts.env,
  });
  const [runtime, entry, needsBuild] = resolveDashboardRuntime(
    directory,
    opts.program,
  );
  if (needsBuild) build(directory, runtime, opts.program);
  startDashboardService(scheduler, config, directory, {
    runtime,
    entry,
    configPath: opts.configPath,
    host: opts.host,
  });
  const readiness = await waitHttpReady(config.dashboard.port, {
    httpGet: opts.httpGet,
    timeout: opts.readyTimeout,
    sleep: opts.sleep,
  });
  if (!readiness.ready) {
    throw new Error(
      `dashboard service started but is not ready: ${readiness.detail}; read ${logFile(opts.host.home)}`,
    );
  }
  return {
    installed: true,
    ready: true,
    scheduler,
    directory,
    url: `http://127.0.0.1:${config.dashboard.port}`,
  };
}

export function remove(
  host: SchedulerHost = SYSTEM_HOST,
): DashboardRemoveResult {
  if (platformScheduler(host) === "launchd") {
    if (launchdLoaded(LABEL, host)) {
      host.launchctl("bootout", `${launchdDomain(host)}/${LABEL}`);
    }
    const agent = plistFile(host.home);
    const existed = existsSync(agent);
    if (existed) unlinkSync(agent);
    return { removed: existed, scheduler: "launchd" };
  }
  const service = serviceFile(host.home);
  const existed = existsSync(service);
  if (existed) {
    host.systemctl("disable", "--now", basename(service));
    unlinkSync(service);
    host.systemctl("daemon-reload");
  }
  return { removed: existed, scheduler: "systemd" };
}

function configuredPort(configPath?: string | null): number {
  try {
    return loadConfig(configPath ?? undefined).dashboard.port;
  } catch (error) {
    if (error instanceof ConfigurationError) return DEFAULT_DASHBOARD_PORT;
    throw error;
  }
}

function isMissingBinaryError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function readServiceState(
  scheduler: "launchd" | "systemd",
  host: SchedulerHost,
): { readonly installed: boolean; readonly loaded: boolean } {
  if (scheduler === "launchd") {
    const installed = existsSync(plistFile(host.home));
    try {
      return { installed, loaded: launchdLoaded(LABEL, host) };
    } catch (error) {
      if (isMissingBinaryError(error)) return { installed, loaded: false };
      throw error;
    }
  }
  const service = serviceFile(host.home);
  const installed = existsSync(service);
  try {
    return {
      installed,
      loaded:
        host.systemctl("is-active", basename(service)).stdout.trim() ===
        "active",
    };
  } catch (error) {
    if (isMissingBinaryError(error)) return { installed, loaded: false };
    throw error;
  }
}

async function probeLoadedReadiness(
  loaded: boolean,
  options?: DashboardStatusOptions,
): Promise<ReadinessResult | null> {
  if (!loaded) return null;
  const resolvedPort =
    options?.port ?? configuredPort(options?.configPath ?? null);
  return checkHttpReadiness(resolvedPort, options?.httpGet ?? localHttpGet);
}

export async function status(
  host: SchedulerHost = SYSTEM_HOST,
  options?: DashboardStatusOptions,
): Promise<DashboardStatusResult> {
  const scheduler = SCHEDULERS[host.platform] ?? null;
  if (scheduler === null) {
    return {
      scheduler: null,
      installed: false,
      loaded: false,
      ready: false,
      readiness: null,
    };
  }
  const { installed, loaded } = readServiceState(scheduler, host);
  const readiness = await probeLoadedReadiness(loaded, options);
  return {
    scheduler,
    installed,
    loaded,
    ready: Boolean(readiness?.ready),
    readiness,
  };
}
