/**
 * Harness profile loader, lookup, listing, and impact preview.
 *
 * Parity port of `src/agent_introspection/host/profiles.py` plus the
 * read-only `harness list` and `harness impact` projections.
 */

import { readFileSync } from "node:fs";
import { parseToml, TomlParseError } from "../core/toml";
import { loadRegistry, type Registry } from "../facts/registry";
import {
  clearProfileAssets,
  readProfileAssetEntries,
  registerProfileAssets,
  resolveProfileAssetDir,
  setProfileAssets,
} from "./profiles-assets";
import {
  VERSION_TIMEOUT_SECONDS,
  buildProfileImpact,
  buildProfileList,
  expandProfileFilePath,
  installedVersion,
  locateBinary,
  type BinaryLocator,
  type HarnessImpactResult,
  type HarnessListEntry,
  type HarnessListResult,
  type HiddenNowEntry,
  type ListProfilesOptions,
  type VersionProbe,
} from "./profiles-cli";
import { parseProfile } from "./profiles-parse";
import {
  OTLP_HTTP_PROTOCOL,
  ProfileError,
  TEMPLATES,
  configPaths,
  expandConfigPath,
  exportContext,
  renderValue,
  resolveConfigPaths,
  transportContext,
  type ConfigFile,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles-paths";
import {
  OTLP_PORTS,
  OTLP_PROTOCOLS,
  equivalentTransport,
  onCollectorHost,
} from "./profiles-transport";
import {
  EXPORTERS,
  FILE_FORMATS,
  HOOK_ADAPTERS,
  PACKAGE,
  PROFILE_STATUSES,
  ROOT_MODES,
  SCHEMA,
  SETTING_GROUPS,
  makeProfile,
  makeSetting,
  requireCondition,
  validateProfiles,
} from "./profiles-validate";

export {
  EXPORTERS,
  FILE_FORMATS,
  HOOK_ADAPTERS,
  OTLP_HTTP_PROTOCOL,
  OTLP_PORTS,
  OTLP_PROTOCOLS,
  PACKAGE,
  PROFILE_STATUSES,
  ProfileError,
  ROOT_MODES,
  SCHEMA,
  SETTING_GROUPS,
  TEMPLATES,
  VERSION_TIMEOUT_SECONDS,
  clearProfileAssets,
  configPaths,
  equivalentTransport,
  expandConfigPath,
  exportContext,
  installedVersion,
  loadRegistry,
  locateBinary,
  makeProfile,
  makeSetting,
  onCollectorHost,
  parseProfile,
  registerProfileAssets,
  renderValue,
  resolveConfigPaths,
  resolveProfileAssetDir,
  setProfileAssets,
  transportContext,
  validateProfiles,
  type BinaryLocator,
  type ConfigFile,
  type HarnessImpactResult,
  type HarnessListEntry,
  type HarnessListResult,
  type HiddenNowEntry,
  type ListProfilesOptions,
  type Profile,
  type Setting,
  type SettingValue,
  type VersionProbe,
};

function parseProfileText(
  text: string,
  registry: Registry,
  where: string,
): Profile {
  let document: Record<string, unknown>;
  try {
    document = parseToml(text);
  } catch (error) {
    if (error instanceof TomlParseError) {
      throw new ProfileError(`${where}: ${error.message}`);
    }
    throw error;
  }
  return parseProfile(document, registry, where);
}

export function loadProfile(filePath: string, registry?: Registry): Profile {
  const reg = registry ?? loadRegistry();
  const text = readFileSync(filePath, "utf8");
  return parseProfileText(text, reg, filePath);
}

export function loadProfiles(registry?: Registry): readonly Profile[] {
  const reg = registry ?? loadRegistry();
  const loaded: Profile[] = [];
  for (const [fileName, text] of readProfileAssetEntries()) {
    const profile = parseProfileText(text, reg, fileName);
    requireCondition(
      fileName === `${profile.key}.toml`,
      `${fileName}: the file name must be ${profile.key}.toml`,
    );
    loaded.push(profile);
  }
  validateProfiles(loaded, reg);
  return loaded;
}

export function resolveProfile(
  name: string,
  profiles?: readonly Profile[],
): Profile {
  const known = profiles ?? loadProfiles();
  for (const profile of known) {
    if (profile.aliases.includes(name)) return profile;
  }
  const names = known.flatMap((p) => p.aliases).join(", ");
  throw new ProfileError(`unknown harness profile ${name}; known: ${names}`);
}

export const profileFor = resolveProfile;

export function listProfiles(
  enabled: readonly string[] | null = null,
  options: ListProfilesOptions = {},
): HarnessListResult {
  const registry = options.registry ?? loadRegistry();
  const profiles = loadProfiles(registry);
  return buildProfileList(profiles, enabled, { ...options, registry });
}

export function impact(
  name: string,
  enabled: readonly string[] | null = null,
  registry?: Registry,
): HarnessImpactResult {
  const reg = registry ?? loadRegistry();
  const filePath = expandProfileFilePath(name);
  const profile =
    filePath !== null
      ? loadProfile(filePath, reg)
      : resolveProfile(name, loadProfiles(reg));
  return buildProfileImpact(profile, enabled, reg);
}
