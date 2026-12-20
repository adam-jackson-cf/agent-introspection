import { parseConfig } from "../core/config";
import { collectorChecks, driftChecks } from "./doctor-checks-collector";
import { factsStoreCheck } from "./doctor-checks-facts";
import {
  harnessChecksStep,
  pipelineHealthChecksStep,
  spoolCheck,
  telemetryServiceChecks,
} from "./doctor-checks-harnesses";
import { dailyAnchorRollupsCheck } from "./doctor-checks-rollups";
import {
  dashboardCheck,
  dashboardServiceCheck,
  factsBackupCheck,
  labelsCheck,
  scheduleChecks,
} from "./doctor-checks-services";
import {
  clickhouseRbacCheck,
  configCheck,
  signozCheck,
} from "./doctor-checks-signoz";
import { guarded, guardedAsync, STATUSES, type Check } from "./doctor-harness";
import {
  createMachineAccess,
  defaultProbes,
  httpGet,
  postJson,
  SYSTEM_MACHINE,
  SYSTEM_NETWORK,
  tcpOpen,
} from "./doctor-probes";
import {
  CLICKHOUSE_HTTP_FIX,
  CONNECT_TIMEOUT_SECONDS,
  DASHBOARD_URL_ENV,
  EMPTY_LOGS_REQUEST,
  GRPC_PORT,
  grpcInUse,
  HTTP_PORT,
  HTTP_TIMEOUT_SECONDS,
  LEFT_TO_THE_HOST,
  notOnThisMachine,
  ROLLUP_STALE_LAG_DAYS,
  type Connect,
  type Connector,
  type DashboardOpener,
  type DoctorReport,
  type DoctorState,
  type DriftProbe,
  type GetProbe,
  type HostOnlyCheckName,
  type LocalGetExecutor,
  type MachineAccess,
  type Network,
  type Options,
  type PostExecutor,
  type PostProbe,
  type Probes,
  type StatusProbe,
  type TcpProbe,
} from "./doctor-types";

export {
  CLICKHOUSE_HTTP_FIX,
  CONNECT_TIMEOUT_SECONDS,
  DASHBOARD_URL_ENV,
  EMPTY_LOGS_REQUEST,
  GRPC_PORT,
  HTTP_PORT,
  HTTP_TIMEOUT_SECONDS,
  LEFT_TO_THE_HOST,
  ROLLUP_STALE_LAG_DAYS,
  SYSTEM_MACHINE,
  SYSTEM_NETWORK,
  createMachineAccess,
  defaultProbes,
  httpGet,
  postJson,
  tcpOpen,
  type Check,
  type Connect,
  type Connector,
  type DashboardOpener,
  type DoctorReport,
  type DriftProbe,
  type GetProbe,
  type HostOnlyCheckName,
  type LocalGetExecutor,
  type MachineAccess,
  type Network,
  type Options,
  type PostExecutor,
  type PostProbe,
  type Probes,
  type StatusProbe,
  type TcpProbe,
};

type CheckStep = readonly [
  string,
  () => Check | readonly Check[] | Promise<Check | readonly Check[]>,
];

function doctorSteps(state: DoctorState): readonly CheckStep[] {
  if (!state.config.machine.additional) {
    return [
      ["signoz", () => signozCheck(state)],
      ["clickhouse_rbac", () => clickhouseRbacCheck(state)],
      ["facts_store", () => factsStoreCheck(state)],
      ["collector", () => collectorChecks(state)],
      ["telemetry_services", () => telemetryServiceChecks(state)],
      ["harnesses", () => harnessChecksStep(state)],
      ["spool", () => spoolCheck(state)],
      ["pipeline_health", () => pipelineHealthChecksStep(state)],
      ["schedule", () => scheduleChecks(state)],
      ["prompt_labels", () => labelsCheck(state)],
      ["dashboard", () => dashboardCheck(state)],
      ["dashboard_service", () => dashboardServiceCheck(state)],
      ["facts_backup", () => factsBackupCheck(state)],
      ["daily_anchor_rollups", () => dailyAnchorRollupsCheck(state)],
    ];
  }
  return [
    ["signoz", () => notOnThisMachine("signoz")],
    ["collector", () => collectorChecks(state)],
    ["telemetry_services", () => telemetryServiceChecks(state)],
    ["harnesses", () => harnessChecksStep(state)],
    ["spool", () => spoolCheck(state)],
    ["schedule", () => notOnThisMachine("schedule")],
    ["prompt_labels", () => notOnThisMachine("prompt_labels")],
    ["dashboard", () => notOnThisMachine("dashboard")],
    ["daily_anchor_rollups", () => notOnThisMachine("daily_anchor_rollups")],
  ];
}

async function runDoctorChecks(
  options: Options,
  probes: Probes,
): Promise<Check[]> {
  const state: DoctorState = {
    options,
    probes,
    config: parseConfig({}),
    run: null,
    enabled: [],
  };
  const found: Check[] = guarded("config", () => configCheck(state));
  for (const [name, produce] of doctorSteps(state)) {
    const produced = await guardedAsync(name, async () => produce());
    found.push(...produced);
  }
  if (options.drift) {
    const drifted = await guardedAsync("drift", () => driftChecks(state));
    found.push(...drifted);
  }
  return grpcInUse(found);
}

/** Run every doctor diagnostic check and return pass status, summary counts, and check details. */
export async function report(
  options: Options = {},
  probes: Probes = defaultProbes(),
): Promise<DoctorReport> {
  const checks = await runDoctorChecks(options, probes);
  const summary: Record<string, number> = {};
  for (const status of STATUSES) {
    summary[status] = 0;
  }
  for (const item of checks) {
    summary[item.status] = (summary[item.status] ?? 0) + 1;
  }
  return {
    passed: (summary["fail"] ?? 0) === 0,
    summary,
    checks,
  };
}

/** Alias for `report()` matching the CLI subcommand name. */
export const doctor = report;
