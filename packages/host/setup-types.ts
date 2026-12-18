/**
 * Shared option types, report types, and error class for `setup`.
 * Ported from `src/agent_introspection/host/setup.py`.
 */

import { SYSTEM_BUN, type BunProgram } from "./dashboard-service";
import { SYSTEM_MACHINE, type MachineAccess } from "./doctor";
import { SYSTEM_HOST, type SchedulerHost } from "./schedule";
import { SYSTEM_OMP, type OmpProgram } from "./telemetry-install";

export const DEFAULT_BACKFILL_DAYS = 90;

export type Progress = (line: string) => void;

export interface SetupOptions {
  readonly configPath?: string | null | undefined;
  readonly clickhouseUrl?: string | null | undefined;
  readonly clickhouseUser?: string | null | undefined;
  readonly clickhousePasswordCommand?: readonly string[] | null | undefined;
  readonly otlpEndpoint?: string | null | undefined;
  readonly allowRemoteClickhouse?: boolean | undefined;
  readonly harnesses?: readonly string[] | null | undefined;
  readonly promptExport?: boolean | undefined;
  readonly typesafeKeyCommand?: readonly string[] | null | undefined;
  readonly backfillDays?: number | undefined;
  readonly installSchedule?: boolean | undefined;
  readonly dashboard?: boolean | undefined;
  readonly dashboardPort?: number | null | undefined;
  readonly repo?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly scheduler?: SchedulerHost | undefined;
  readonly bun?: BunProgram | undefined;
  readonly machine?: MachineAccess | undefined;
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface NormalizedSetupOptions {
  readonly configPath: string | null;
  readonly clickhouseUrl: string | null;
  readonly clickhouseUser: string | null;
  readonly clickhousePasswordCommand: readonly string[] | null;
  readonly otlpEndpoint: string | null;
  readonly allowRemoteClickhouse: boolean;
  readonly harnesses: readonly string[] | null;
  readonly promptExport: boolean;
  readonly typesafeKeyCommand: readonly string[] | null;
  readonly backfillDays: number;
  readonly installSchedule: boolean;
  readonly dashboard: boolean;
  readonly dashboardPort: number | null;
  readonly repo: string | null;
  readonly dryRun: boolean;
  readonly omp: OmpProgram;
  readonly scheduler: SchedulerHost;
  readonly bun: BunProgram;
  readonly machine: MachineAccess;
  readonly home: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>> | undefined;
}

export interface WriteConfigReport {
  readonly path: string;
  readonly action: "add" | "change" | "unchanged";
  readonly backup: string | null;
  readonly diff: string;
  readonly harnesses: string[];
  readonly retired_removed: string[];
  readonly notes: string[];
}

export interface SetupReport {
  readonly dry_run: boolean;
  readonly passed: boolean;
  readonly stopped_at?: string;
  readonly error?: string;
  readonly steps: Record<string, unknown>;
  readonly doctor?: Record<string, unknown>;
}

export class SetupError extends Error {
  readonly step: string;

  constructor(step: string, detail: string) {
    super(detail);
    this.name = "SetupError";
    this.step = step;
  }
}

function defaultNormalizedOptions(): NormalizedSetupOptions {
  return {
    configPath: null,
    clickhouseUrl: null,
    clickhouseUser: null,
    clickhousePasswordCommand: null,
    otlpEndpoint: null,
    allowRemoteClickhouse: false,
    harnesses: null,
    promptExport: false,
    typesafeKeyCommand: null,
    backfillDays: DEFAULT_BACKFILL_DAYS,
    installSchedule: true,
    dashboard: true,
    dashboardPort: null,
    repo: null,
    dryRun: false,
    omp: SYSTEM_OMP,
    scheduler: SYSTEM_HOST,
    bun: SYSTEM_BUN,
    machine: SYSTEM_MACHINE,
    home: undefined,
    env: undefined,
  };
}

export function normalizeSetupOptions(
  options: SetupOptions = {},
): NormalizedSetupOptions {
  const merged: Record<string, unknown> = { ...defaultNormalizedOptions() };
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged as unknown as NormalizedSetupOptions;
}
