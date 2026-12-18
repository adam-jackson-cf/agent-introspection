/**
 * Harness listing, onboarding impact preview, export configuration, and hook
 * lifecycle operations.
 * Ported from `src/agent_introspection/host/harness_config.py`.
 */

import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  installedVersion,
  OMP_PLUGIN_LINK,
  resolveStrictFalse,
  type VersionProbe,
} from "./doctor-harness";
import {
  configTargets,
  configureFile,
  hooksChanged,
  nextSteps,
  registeredProfile,
  shownConfigValue,
  type ConfiguredFileResult,
  type ConfigureOptions,
  type SettingChange,
} from "./harness-config-plan";
import {
  exportContext,
  impact,
  listProfiles,
  loadProfiles,
  resolveProfile,
  type HarnessImpactResult,
  type HarnessListResult,
  type Profile,
} from "./profiles";
import {
  installHarnessHooks,
  readExistingRelayConfig,
  removeHarnessHooks,
  requireExporter,
  requireOmp,
  resolveRelayConfigPath,
  SYSTEM_OMP,
  type OmpProgram,
} from "./telemetry-install";

export {
  SYSTEM_OMP,
  configTargets,
  shownConfigValue,
  type ConfiguredFileResult,
  type ConfigureOptions,
  type HarnessImpactResult,
  type HarnessListResult,
  type OmpProgram,
  type SettingChange,
};

export interface RemoveHooksOptions {
  readonly dryRun?: boolean | undefined;
  readonly roots?: readonly string[] | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface RemoveHooksResult {
  readonly harness: string;
  readonly dry_run: boolean;
  readonly hooks: Record<string, unknown>;
  readonly next_steps: string[];
}

export interface ConfigureResult {
  readonly harness: string;
  readonly dry_run: boolean;
  readonly prompt_export: boolean;
  readonly force: boolean;
  readonly otlp_endpoint: string;
  readonly files: ConfiguredFileResult[];
  readonly hooks: Record<string, unknown>;
  readonly next_steps: string[];
}

export function ompPluginInstalled(home: string): boolean {
  try {
    return lstatSync(join(home, OMP_PLUGIN_LINK)).isSymbolicLink();
  } catch {
    return false;
  }
}

export function profileKeys(enabled: readonly string[]): string[] {
  const known = loadProfiles();
  const keys: string[] = [];
  for (const name of enabled) {
    const key = resolveProfile(name, known).key;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function harnessList(
  enabled: readonly string[] | null,
  options?: {
    readonly versions?: boolean | undefined;
    readonly version?: VersionProbe | undefined;
  },
): HarnessListResult {
  return listProfiles(enabled, {
    versions: options?.versions ?? true,
    versionProbe: options?.version ?? ((argv) => installedVersion(argv)),
  });
}

export function listedVersion(
  profile: Profile,
  binaryPath: string | null,
  run: boolean,
  versionProbe: VersionProbe = (argv) => installedVersion(argv),
): {
  readonly installed_version: string | null;
  readonly version_verified: boolean | null;
  readonly version_note?: string;
} {
  if (binaryPath === null) {
    return { installed_version: null, version_verified: null };
  }
  const command = [profile.binary, ...profile.versionArgs].join(" ");
  if (!run || profile.versionArgs.length === 0) {
    const reason = !run ? "--no-version" : "the profile names no version_args";
    return {
      installed_version: null,
      version_verified: null,
      version_note: `not run (${reason})`,
    };
  }
  let version: string;
  try {
    version = versionProbe([binaryPath, ...profile.versionArgs]);
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return {
      installed_version: null,
      version_verified: null,
      version_note: `\`${command}\` failed (${name})`,
    };
  }
  if (!version) {
    return {
      installed_version: null,
      version_verified: null,
      version_note: `\`${command}\` printed no version`,
    };
  }
  return {
    installed_version: version,
    version_verified: profile.verifiedVersions.includes(version),
  };
}

export function harnessImpact(
  name: string,
  enabled: readonly string[] | null,
): HarnessImpactResult {
  return impact(name, enabled);
}

function settingsFiles(
  profile: Profile,
  roots: readonly string[],
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const out: string[] = [];
  for (const configFile of profile.configFiles) {
    if (configFile.format !== "json") continue;
    out.push(...configTargets(configFile, roots, { home, env }));
  }
  return out;
}

export function removeHooks(
  name: string,
  options: RemoveHooksOptions = {},
): RemoveHooksResult {
  const profile = registeredProfile(name);
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  const roots = options.roots ?? [];
  const omp = options.omp ?? SYSTEM_OMP;
  const hooks = removeHarnessHooks(
    profile.hookAdapter,
    settingsFiles(profile, roots, home, env),
    { home, dryRun, omp },
  );
  return {
    harness: profile.key,
    dry_run: dryRun,
    hooks,
    next_steps: nextSteps(profile, hooksChanged(hooks)),
  };
}

function resolveEffectiveOtlpEndpoint(
  otlpEndpoint: string | null | undefined,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null | undefined {
  if (otlpEndpoint) return otlpEndpoint;
  return (
    readExistingRelayConfig(resolveRelayConfigPath(home, env))?.proxyEndpoint ??
    otlpEndpoint
  );
}

export function configure(
  name: string,
  otlpEndpoint: string | null | undefined,
  options: ConfigureOptions = {},
): ConfigureResult {
  const profile = registeredProfile(name);
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const context = exportContext(
    profile,
    resolveEffectiveOtlpEndpoint(otlpEndpoint, home, env),
  );
  const roots = options.roots ?? [];
  const omp = options.omp ?? SYSTEM_OMP;
  const dryRun = Boolean(options.dryRun);
  const promptExport = Boolean(options.promptExport);
  const force = Boolean(options.force);

  requireOmp(profile.hookAdapter, omp);
  requireExporter(profile.exporter, home, omp.locate);

  const files: ConfiguredFileResult[] = [];
  for (const configFile of profile.configFiles) {
    for (const targetPath of configTargets(configFile, roots, { home, env })) {
      files.push(
        configureFile(profile, configFile, targetPath, options, context),
      );
    }
  }
  const written = new Set(
    files
      .filter((item) => item.written)
      .map((item) => resolveStrictFalse(item.path)),
  );
  const hooks = profile.hookAdapter
    ? installHarnessHooks(
        profile.hookAdapter,
        settingsFiles(profile, roots, home, env),
        {
          home,
          endpoint: context["otlp_endpoint"],
          promptExport,
          dryRun,
          backedUp: written,
          omp,
          env,
        },
      )
    : {};
  const changed =
    hooksChanged(hooks) ||
    files.some((item) =>
      item.changes.some(
        (change) => change.action === "add" || change.action === "change",
      ),
    );
  return {
    harness: profile.key,
    dry_run: dryRun,
    prompt_export: promptExport,
    force,
    otlp_endpoint: context["otlp_endpoint"]!,
    files,
    hooks,
    next_steps: nextSteps(profile, changed),
  };
}
