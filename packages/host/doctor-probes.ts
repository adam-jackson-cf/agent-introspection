/**
 * Default machine access and probe factories for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { runner, SYSTEM_CLICKHOUSE } from "../core/clickhouse";
import { status as dashboardStatus } from "./dashboard-service";
import { installedVersion, SYSTEM_HARNESS } from "./doctor-harness";
import { httpGet, postJson, SYSTEM_NETWORK, tcpOpen } from "./doctor-network";
import type { MachineAccess, Probes } from "./doctor-types";
import { driftReport, fingerprintDir } from "./producers";
import { scheduleStatus, SYSTEM_HOST, type SchedulerHost } from "./schedule";
import { detect, SYSTEM_DETECT } from "./signoz";

export { httpGet, postJson, SYSTEM_NETWORK, tcpOpen };

export const SYSTEM_MACHINE: MachineAccess = Object.freeze({
  network: SYSTEM_NETWORK,
  signoz: SYSTEM_DETECT,
  version: (argv: readonly string[]) => installedVersion(argv),
  clickhouse: SYSTEM_CLICKHOUSE,
  dashboardOpen: null,
});

export function createMachineAccess(
  overrides: Partial<MachineAccess> = {},
): MachineAccess {
  return Object.freeze({ ...SYSTEM_MACHINE, ...overrides });
}

export function defaultProbes(
  scheduler: SchedulerHost = SYSTEM_HOST,
  machine: MachineAccess = SYSTEM_MACHINE,
): Probes {
  const get = (url: string) => httpGet(url, machine.network);
  return {
    connect: (config) => runner(config, machine.clickhouse),
    tcpOpen: (host, port) => tcpOpen(host, port, machine.network),
    postJson: (url, body) => postJson(url, body, machine.network),
    httpGet: get,
    scheduleStatus: () => scheduleStatus(scheduler),
    dashboardStatus: async () =>
      (await dashboardStatus(scheduler, { httpGet: get })) as unknown as Record<
        string,
        unknown
      >,
    detect: async () =>
      (await detect(null, null, machine.signoz)) as unknown as Record<
        string,
        unknown
      >,
    driftReport: (run, savedDir, services) =>
      driftReport(run, savedDir ?? fingerprintDir(), services),
    harness: {
      which: SYSTEM_HARNESS.which,
      version: machine.version,
      get environ() {
        return SYSTEM_HARNESS.environ;
      },
      get home() {
        return scheduler.home ?? SYSTEM_HARNESS.home;
      },
    },
  };
}
