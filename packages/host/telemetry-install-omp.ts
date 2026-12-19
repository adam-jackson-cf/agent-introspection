/**
 * OMP extension installation, unlinking, and prerequisite checks.
 * Ported from `src/agent_introspection/host/telemetry_install.py`.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadRuntimeAsset } from "./runtime-assets";
import {
  AGY_OTEL_FIX,
  agyOtelProblems,
  MANAGED_RUNTIME,
  OMP_PLUGIN_LINK,
} from "./runtime-constants";
import {
  isDirectory,
  OMP_PLUGIN,
  safeRealpath,
  SYSTEM_OMP,
  TelemetryInstallError,
  whichBinary,
  writeManagedFile,
  type Locator,
  type ManagedFileResult,
  type OmpProgram,
} from "./telemetry-install-types";

export interface OmpPluginActionResult {
  readonly plugin: string;
  readonly action: string;
}

export interface OmpExtensionResult {
  readonly files: ManagedFileResult[];
  readonly plugin: OmpPluginActionResult;
}

function isSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function requireOmp(adapter: string, omp: OmpProgram): string {
  if (adapter !== "omp") return "";
  const binary = omp.locate("omp");
  if (binary === null) {
    throw new TelemetryInstallError(
      "omp is not on PATH: install omp before its activity hooks",
    );
  }
  return binary;
}

export function requireExporter(
  exporter: string,
  home: string,
  locate: Locator = whichBinary,
): void {
  if (exporter !== "agy-otel") return;
  const problems = agyOtelProblems(home, locate);
  if (problems.length > 0) {
    throw new TelemetryInstallError(
      `agy-otel exporter is not ready (${problems.join("; ")}): ${AGY_OTEL_FIX}`,
    );
  }
}

function runOmpCommand(args: readonly string[], omp: OmpProgram): void {
  const binary = requireOmp("omp", omp);
  let result;
  try {
    result = omp.run([binary, ...args]);
  } catch (error) {
    throw new TelemetryInstallError(
      `\`omp ${args.join(" ")}\` failed: ${String(error)}`,
    );
  }
  if (result.returncode !== 0) {
    throw new TelemetryInstallError(
      `\`omp ${args.join(" ")}\` exited ${result.returncode}`,
    );
  }
}

function linkOmpDirectory(
  home: string,
  managedDir: string,
  link: string,
  omp: OmpProgram,
  activate: boolean,
): void {
  const ompBin =
    activate && safeRealpath(home) === safeRealpath(homedir())
      ? omp.locate("omp")
      : null;
  let linkedViaCli = false;
  if (ompBin) {
    try {
      linkedViaCli =
        omp.run([ompBin, "plugin", "link", managedDir]).returncode === 0;
    } catch {
      linkedViaCli = false;
    }
  }
  if (!linkedViaCli) {
    mkdirSync(dirname(link), { recursive: true });
    if (isSymlink(link)) unlinkSync(link);
    if (!existsSync(link)) symlinkSync(managedDir, link);
  }
}

function isOmpLinked(link: string, managedDir: string): boolean {
  return (
    existsSync(link) &&
    isDirectory(managedDir) &&
    safeRealpath(link) === safeRealpath(managedDir)
  );
}

export function wireOmpExtension(
  home: string,
  options?: {
    omp?: OmpProgram | undefined;
    dryRun?: boolean | undefined;
    activate?: boolean | undefined;
  },
): OmpExtensionResult {
  const omp = options?.omp ?? SYSTEM_OMP;
  const dryRun = options?.dryRun ?? false;
  const activate = options?.activate ?? true;
  const managedDir = join(home, MANAGED_RUNTIME, "omp");
  const filesRes = [
    writeManagedFile(
      join(managedDir, "activity.ts"),
      loadRuntimeAsset("omp/activity.ts"),
      0o644,
      { dryRun },
    ),
    writeManagedFile(
      join(managedDir, "package.json"),
      loadRuntimeAsset("omp/package.json"),
      0o644,
      { dryRun },
    ),
  ];
  const link = join(home, OMP_PLUGIN_LINK);
  const linked = isOmpLinked(link, managedDir);
  if (!linked && !dryRun) {
    linkOmpDirectory(home, managedDir, link, omp, activate);
  }
  return {
    files: filesRes,
    plugin: { plugin: OMP_PLUGIN, action: linked ? "unchanged" : "link" },
  };
}

export function unlinkOmpExtension(
  home: string,
  options?: { omp?: OmpProgram | undefined; dryRun?: boolean | undefined },
): OmpPluginActionResult {
  const omp = options?.omp ?? SYSTEM_OMP;
  const dryRun = options?.dryRun ?? false;
  const link = join(home, OMP_PLUGIN_LINK);
  if (!isSymlink(link) && !existsSync(link)) {
    return { plugin: OMP_PLUGIN, action: "unchanged" };
  }
  if (!dryRun) runOmpCommand(["plugin", "uninstall", OMP_PLUGIN], omp);
  return { plugin: OMP_PLUGIN, action: "remove" };
}
