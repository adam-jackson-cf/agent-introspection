/**
 * Shared types, constants, and pure formatting helpers for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import type { ClickHouseAccess, SqlRunner } from "../core/clickhouse";
import type { AppConfig } from "../core/config";
import {
  ROLLUP_HISTORY_REFRESHER,
  ROLLUP_TABLE,
  ROLLUP_TODAY_REFRESHER,
} from "../facts/rollups";
import type { HttpResponse } from "./dashboard-service";
import {
  check,
  cliCommand,
  isPlainRecord,
  type Check,
  type HarnessProbes,
  type VersionProbe,
} from "./doctor-harness";
import type { DriftReport } from "./producers";
import { OTLP_PORTS } from "./profiles";
import type { DetectAccess } from "./signoz";

export const HTTP_PORT: number = OTLP_PORTS["http"] ?? 4318;
export const GRPC_PORT: number = OTLP_PORTS["grpc"] ?? 4317;
export const CONNECT_TIMEOUT_SECONDS = 2;
export const HTTP_TIMEOUT_SECONDS = 2;
export const EMPTY_LOGS_REQUEST = Buffer.from('{"resourceLogs":[]}', "utf8");
export const DASHBOARD_URL_ENV = "INTROSPECTION_CLICKHOUSE_URL";
export const UNREACHABLE_DETAIL =
  "ClickHouse is unreachable (see the signoz check)";
export const NO_CLICKHOUSE_DETAIL =
  "an additional machine has no ClickHouse; run doctor on the host";
export const ON_THE_HOST_FIX = "run `agent-introspection doctor` on the host";
export const LEFT_TO_THE_HOST = {
  signoz: "SigNoz, its collector, and its ClickHouse run on the host",
  schedule: "the host's scheduled `facts sync` loads every machine's records",
  prompt_labels: "the host's `facts sync` labels prompts with its own key",
  dashboard: "the dashboard reads the host's ClickHouse",
  daily_anchor_rollups: "the host's ClickHouse maintains daily_anchor_rollups",
} as const;
export type HostOnlyCheckName = keyof typeof LEFT_TO_THE_HOST;

export const ROLLUP_STALE_LAG_DAYS = 1;
export const ROLLUP_REFRESHERS = [
  ROLLUP_TODAY_REFRESHER,
  ROLLUP_HISTORY_REFRESHER,
] as const;
export const REQUIRED_FACTS_TABLES = [
  "spans",
  "logs",
  "hook_events",
  "prompt_labels",
  ROLLUP_TABLE,
] as const;
export const REQUIRED_FACTS_REFRESHERS = [
  "load_spans",
  "load_logs",
  "load_hook_events",
  ...ROLLUP_REFRESHERS,
] as const;
export const CLICKHOUSE_HTTP_FIX =
  "point [signoz] clickhouse_url at ClickHouse's HTTP interface on this machine: " +
  "SigNoz does not publish port 8123 by default, so publish it on loopback with the " +
  "opt-in Compose override in the onboarding skill's " +
  "scripts/signoz/docker-compose.clickhouse-http.yaml, or use OrbStack's " +
  "http://<clickhouse container>.orb.local:8123";

export type Connect = (config: AppConfig) => SqlRunner | Promise<SqlRunner>;
export type TcpProbe = (
  host: string,
  port: number,
) => boolean | Promise<boolean>;
export type PostProbe = (
  url: string,
  body: Uint8Array | Buffer | string,
) => number | Promise<number>;
export type GetProbe = (url: string) => HttpResponse | Promise<HttpResponse>;
export type StatusProbe = () =>
  Record<string, unknown> | Promise<Record<string, unknown>>;
export type DriftProbe = (
  run: SqlRunner,
  savedDir: string | null,
  services: readonly string[],
) =>
  | DriftReport
  | Record<string, unknown>
  | Promise<DriftReport | Record<string, unknown>>;
export type DashboardOpener = (
  url: string,
  timeoutSeconds: number,
) => Promise<unknown> | unknown;

export type Connector = (
  host: string,
  port: number,
) => Promise<boolean> | boolean;
export type PostExecutor = (
  url: string,
  body: Buffer,
) => Promise<number> | number;
export type LocalGetExecutor = (
  url: string,
) => Promise<readonly [number, Buffer]> | readonly [number, Buffer];

export interface Network {
  readonly connect: Connector;
  readonly postJson: PostExecutor;
  readonly openLocal: LocalGetExecutor;
}

export interface Options {
  readonly configPath?: string | null | undefined;
  readonly live?: boolean | undefined;
  readonly drift?: boolean | undefined;
  readonly relayState?: string | null | undefined;
  readonly fingerprints?: string | null | undefined;
  readonly backupDir?: string | null | undefined;
}

export interface MachineAccess {
  readonly network: Network;
  readonly signoz: DetectAccess;
  readonly version: VersionProbe;
  readonly clickhouse: ClickHouseAccess;
  readonly dashboardOpen?: DashboardOpener | null | undefined;
}

export interface Probes {
  readonly connect: Connect;
  readonly tcpOpen: TcpProbe;
  readonly postJson: PostProbe;
  readonly httpGet: GetProbe;
  readonly scheduleStatus: StatusProbe;
  readonly dashboardStatus: StatusProbe;
  readonly detect: StatusProbe;
  readonly driftReport: DriftProbe;
  readonly harness: HarnessProbes;
}

export interface DoctorReport {
  readonly passed: boolean;
  readonly summary: Record<string, number>;
  readonly checks: Check[];
}

export interface DoctorState {
  readonly options: Options;
  readonly probes: Probes;
  config: AppConfig;
  run: SqlRunner | null;
  enabled: readonly string[];
}

export function noRunReason(config: AppConfig): string {
  return config.machine.additional ? NO_CLICKHOUSE_DETAIL : UNREACHABLE_DETAIL;
}

export function doctorCmd(options: Options, subcommand: string): string {
  return cliCommand(subcommand, options.configPath);
}

export function notOnThisMachine(name: HostOnlyCheckName): Check {
  const reason = LEFT_TO_THE_HOST[name];
  return check(
    name,
    "info",
    `not checked on an additional machine: ${reason}`,
    ON_THE_HOST_FIX,
  );
}

export function serviceNameOf(item: unknown): string {
  if (typeof item === "string") return item;
  if (isPlainRecord(item)) return String(item["service"] ?? "");
  return String(item ?? "");
}

export function addressOf(url: string): readonly [string, number] {
  try {
    const parts = new URL(url);
    const host = parts.hostname.replace(/^\[|\]$/g, "");
    const defaultPort = parts.protocol === "https:" ? 443 : 80;
    const port = parts.port ? Number.parseInt(parts.port, 10) : defaultPort;
    return [host, port];
  } catch {
    return ["", 80];
  }
}

export function parseJsonRows(raw: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainRecord(parsed)) {
      throw new TypeError("expected JSON object row");
    }
    rows.push(parsed);
  }
  return rows;
}

export function grpcInUse(found: readonly Check[]): Check[] {
  const userSet = new Set<string>();
  for (const item of found) {
    if (
      item.name === "export_settings" &&
      item.detail.includes("satisfied (grpc)")
    ) {
      userSet.add(String(item["harness"]));
    }
  }
  if (userSet.size === 0) return [...found];
  const users = [...userSet].sort();
  const fix =
    `${users.join(", ")} export over OTLP/gRPC: publish the collector's port ` +
    `${GRPC_PORT}, or switch their exporter to OTLP/HTTP`;
  return found.map((item) =>
    item.name === "collector_grpc" && item.status === "info"
      ? { ...item, status: "warn", fix }
      : item,
  );
}

export function errorName(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return "Error";
}

export function responseText(body: Uint8Array | Buffer | string): string {
  return typeof body === "string" ? body : Buffer.from(body).toString("utf8");
}
