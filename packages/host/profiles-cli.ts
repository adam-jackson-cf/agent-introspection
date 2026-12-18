/**
 * Read-only harness listing, binary/version probing, and onboarding impact
 * projections matching `agent-introspection harness list` and `harness impact`.
 */

import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, sep } from "node:path";
import {
  OUTCOMES,
  impact as capabilitiesImpact,
  project as capabilitiesProject,
  type Impact,
} from "../facts/capabilities";
import {
  enabledHarnesses,
  hiddenSignals,
  loadRegistry,
  type Registry,
} from "../facts/registry";
import { ProfileError, type Profile } from "./profiles-paths";

export const VERSION_TIMEOUT_SECONDS = 5;
const VERSION_RE = /\d+(?:\.\d+)+/;

export type VersionProbe = (argv: readonly string[]) => string;
export type BinaryLocator = (binary: string) => string | null;

export interface ListProfilesOptions {
  readonly versions?: boolean | undefined;
  readonly versionProbe?: VersionProbe | undefined;
  readonly locate?: BinaryLocator | undefined;
  readonly registry?: Registry | undefined;
}

export interface HarnessListEntry {
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly registry_keys: string[];
  readonly service_names: string[];
  readonly enabled: boolean;
  readonly enabled_keys: string[];
  readonly binary: string;
  readonly binary_found: boolean;
  readonly binary_path: string | null;
  readonly installed_version: string | null;
  readonly version_verified: boolean | null;
  readonly version_note?: string;
  readonly verified_versions: string[];
  readonly hook_adapter: string;
  readonly exporter: string;
}

export interface HarnessListResult {
  readonly enabled: string[];
  readonly harnesses: HarnessListEntry[];
}

export interface HiddenNowEntry {
  readonly signal: string;
  readonly title: string;
  readonly missing: string;
  readonly note: string;
}

export interface HarnessImpactResult extends Impact {
  readonly status: string;
  readonly projection: Record<string, Record<string, number>>;
  readonly already_enabled?: string[];
  readonly note?: string;
  readonly hidden_now?: HiddenNowEntry[];
}

function isExecutableFile(target: string): boolean {
  try {
    if (!statSync(target).isFile()) return false;
    accessSync(target, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function locateBinary(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  if (!name) return null;
  if (name.includes(sep)) return isExecutableFile(name) ? name : null;
  const pathEnv = env["PATH"] ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function installedVersion(
  argv: readonly string[],
  timeoutSeconds = VERSION_TIMEOUT_SECONDS,
): string {
  const [command, ...args] = argv;
  if (!command) return "";
  const completed = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Math.round(timeoutSeconds * 1000),
  });
  if (completed.error) throw completed.error;
  const match =
    VERSION_RE.exec(completed.stdout ?? "") ??
    VERSION_RE.exec(completed.stderr ?? "");
  return match ? match[0] : "";
}

function listedVersion(
  profile: Profile,
  binaryPath: string | null,
  run: boolean,
  probe: VersionProbe,
): Pick<
  HarnessListEntry,
  "installed_version" | "version_verified" | "version_note"
> {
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
    version = probe([binaryPath, ...profile.versionArgs]);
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

export function buildProfileList(
  profiles: readonly Profile[],
  enabled: readonly string[] | null,
  options: ListProfilesOptions,
): HarnessListResult {
  const registry = options.registry ?? loadRegistry();
  const harnesses = enabledHarnesses(registry, enabled);
  const harnessSet = new Set(harnesses);
  const versions = options.versions ?? true;
  const probe = options.versionProbe ?? installedVersion;
  const locate = options.locate ?? locateBinary;
  const items = profiles.map((profile): HarnessListEntry => {
    const enabledKeys = profile.registryKeys.filter((k) => harnessSet.has(k));
    const binaryPath = locate(profile.binary);
    return {
      key: profile.key,
      title: profile.title,
      status: profile.status,
      registry_keys: [...profile.registryKeys],
      service_names: [...profile.serviceNames],
      enabled: enabledKeys.length > 0,
      enabled_keys: enabledKeys,
      binary: profile.binary,
      binary_found: binaryPath !== null,
      binary_path: binaryPath,
      ...listedVersion(profile, binaryPath, versions, probe),
      verified_versions: [...profile.verifiedVersions],
      hook_adapter: profile.hookAdapter,
      exporter: profile.exporter,
    };
  });
  return { enabled: [...harnesses], harnesses: items };
}

function summarizeProjection(
  profile: Profile,
  registry: Registry,
): Record<string, Record<string, number>> {
  const surfaces =
    profile.registryKeys.length > 0 ? profile.registryKeys : [""];
  const summary: Record<string, Record<string, number>> = {};
  for (const surface of surfaces) {
    const projected = capabilitiesProject(profile, registry, surface);
    const counts: Record<string, number> = {};
    for (const outcome of OUTCOMES) counts[outcome] = 0;
    for (const value of Object.values(projected)) {
      counts[value] = (counts[value] ?? 0) + 1;
    }
    summary[surface || profile.key] = counts;
  }
  return summary;
}

export function expandProfileFilePath(name: string): string | null {
  if (!name.endsWith(".toml") && !name.includes(sep)) return null;
  const expanded = name.startsWith("~/")
    ? join(homedir(), name.slice(2))
    : name === "~"
      ? homedir()
      : name;
  let isFile = false;
  try {
    isFile = statSync(expanded).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) throw new ProfileError(`no profile file at ${name}`);
  return expanded;
}

export function buildProfileImpact(
  profile: Profile,
  enabled: readonly string[] | null,
  registry: Registry,
): HarnessImpactResult {
  const base = capabilitiesImpact(enabled, profile, registry);
  const harnesses = enabledHarnesses(registry, enabled);
  const harnessSet = new Set(harnesses);
  const already = profile.registryKeys.filter((k) => harnessSet.has(k));
  return {
    ...base,
    status: profile.status,
    projection: summarizeProjection(profile, registry),
    ...(already.length > 0
      ? {
          already_enabled: already,
          note:
            `${profile.title} is already enabled; hidden_now lists the signals it keeps ` +
            "hidden on this machine",
          hidden_now: hiddenSignals(registry, already).map((row) => ({
            signal: String(row["signal"]),
            title: String(row["title"]),
            missing: String(row["missing"]),
            note: String(row["note"]),
          })),
        }
      : {}),
  };
}
