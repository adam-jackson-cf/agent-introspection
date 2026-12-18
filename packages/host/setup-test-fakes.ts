/**
 * Reusable fake setup host and doctor test assertion helpers for
 * `doctor-setup.test.ts`.
 */

import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { FactsError } from "../core/clickhouse";
import type { BunProgram } from "./dashboard-service";
import {
  createMachineAccess,
  doctor,
  type Check,
  type DoctorReport,
  type MachineAccess,
  type Options,
  type Probes,
} from "./doctor";
import {
  LOCAL_GET,
  makeClickHouseAccess,
  makeFakeProbes,
  makeFakeSql,
  writeText,
  type FakeSqlOptions,
} from "./doctor-test-fakes";
import { createSchedulerHost, type SchedulerHost } from "./schedule";
import type { SetupOptions } from "./setup";
import { createDetectAccess } from "./signoz";
import type { OmpProgram } from "./telemetry-install";

export const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const OK_CMD = { returncode: 0, stdout: "", stderr: "" };

export const FAIL_POST = (): number => {
  throw new FactsError("connection reset");
};

export function findCheck(report: DoctorReport, name: string): Check {
  const found = report.checks.find((item) => item.name === name);
  if (!found) throw new Error(`missing check ${name}`);
  return found;
}

export const statusOf = (report: DoctorReport, name: string): string =>
  findCheck(report, name).status;

export const sumValues = (record: Readonly<Record<string, number>>): number =>
  Object.values(record).reduce((a, b) => a + b, 0);

export const statusesNamed = (report: DoctorReport, name: string): string[] =>
  report.checks.filter((c) => c.name === name).map((c) => c.status);

export const hasCheckNamed = (report: DoctorReport, name: string): boolean =>
  report.checks.some((c) => c.name === name);

export const hasPrefix = (lines: readonly string[], prefix: string): boolean =>
  lines.some((line) => line.startsWith(prefix));

export function runHostDoctor(
  dir: string,
  sql: ReturnType<typeof makeFakeSql> | null,
  cfgText = "",
  opts: Options = {},
  probeOverrides: Partial<Probes> = {},
): Promise<DoctorReport> {
  const cfg = writeText(join(dir, "config.toml"), cfgText);
  return doctor(
    { configPath: cfg, backupDir: join(dir, "backups"), ...opts },
    makeFakeProbes(dir, sql, probeOverrides),
  );
}

export function makeFakeSetupHost(root: string, opts: FakeSqlOptions = {}) {
  const [home, binDir, lingerDir] = ["home", "bin", "linger"].map((name) => {
    const dir = join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }) as [string, string, string];
  writeText(join(binDir, "node"), "#!/bin/sh\n");
  writeText(join(binDir, "agent-introspection.mjs"), "// entry\n");
  const statements: string[] = [];
  const urls: string[] = [];
  const bunCalls: string[][] = [];
  const systemctlCalls: string[][] = [];
  const scheduler: SchedulerHost = createSchedulerHost({
    platform: "linux",
    executablePath: join(binDir, "node"),
    scriptPath: join(binDir, "agent-introspection.mjs"),
    lingerDirectory: lingerDir,
    home,
    user: "tester",
    which: (name) => `/usr/bin/${name}`,
    systemctl: (...args) => {
      systemctlCalls.push(args);
      return args[0] === "is-active"
        ? { returncode: 0, stdout: "active\n", stderr: "" }
        : OK_CMD;
    },
  });
  const bun: BunProgram = {
    locate: () => "/fake/bin/bun",
    run: (cmd) => {
      bunCalls.push([...cmd]);
      return OK_CMD;
    },
  };
  const omp: OmpProgram = { locate: () => "/fake/bin/omp", run: () => OK_CMD };
  const machine: MachineAccess = createMachineAccess({
    clickhouse: makeClickHouseAccess(
      makeFakeSql({ ...opts, log: statements }),
      urls,
    ),
    signoz: createDetectAccess({
      locate: () => null,
      connect: () => false,
      openLocal: () => "",
    }),
    network: { connect: () => true, postJson: () => 200, openLocal: LOCAL_GET },
    version: () => "2.1.76",
  });
  return {
    home,
    configPath: join(root, "config.toml"),
    scheduler,
    bun,
    omp,
    machine,
    statements,
    urls,
    bunCalls,
    systemctlCalls,
  };
}

export type FakeSetupHost = ReturnType<typeof makeFakeSetupHost>;

export function hostSetupOptions(
  host: FakeSetupHost,
  overrides: Partial<SetupOptions> = {},
): SetupOptions {
  return {
    configPath: host.configPath,
    repo: REPO_ROOT,
    backfillDays: 1,
    scheduler: host.scheduler,
    bun: host.bun,
    omp: host.omp,
    machine: host.machine,
    home: host.home,
    env: { HOME: host.home },
    ...overrides,
  };
}
