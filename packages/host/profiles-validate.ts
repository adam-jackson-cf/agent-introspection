/**
 * Field readers, model constructors, and cross-registry validation for
 * harness profiles.
 */

import type { CapabilityClaim } from "../facts/capabilities";
import type { Registry } from "../facts/registry";
import {
  ProfileError,
  compareCodePoints,
  isRecord,
  renderValue,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles-paths";

export const SCHEMA = "agent-introspection.harness-profile/1";
export const PACKAGE = "agent_introspection.host.harness_profiles";
export const PROFILE_STATUSES = ["registered", "candidate"] as const;
export const EXPORTERS = ["agy-otel"] as const;
export const HOOK_ADAPTERS = ["claude-code", "omp"] as const;
export const FILE_FORMATS = ["json", "toml", "dotenv"] as const;
export const ROOT_MODES = ["first", "each"] as const;
export const SETTING_GROUPS = ["export", "prompt_export"] as const;

export function requireCondition(condition: boolean, message: string): void {
  if (!condition) throw new ProfileError(message);
}

export function readText(
  table: Readonly<Record<string, unknown>>,
  key: string,
  where: string,
): string {
  const value = table[key];
  requireCondition(
    typeof value === "string" && value.trim() !== "",
    `${where}: ${key} must be text`,
  );
  return value as string;
}

export function readOptionalText(
  table: Readonly<Record<string, unknown>>,
  key: string,
  where: string,
): string {
  const value = Object.hasOwn(table, key) ? table[key] : "";
  requireCondition(typeof value === "string", `${where}: ${key} must be text`);
  return value as string;
}

export function readTexts(
  table: Readonly<Record<string, unknown>>,
  key: string,
  where: string,
  allowEmpty = false,
): readonly string[] {
  const value = Object.hasOwn(table, key) ? table[key] : [];
  const valid =
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.every((item) => typeof item === "string" && item !== "");
  requireCondition(
    valid,
    `${where}: ${key} must be a ${allowEmpty ? "" : "non-empty "}list of text`,
  );
  return [...(value as string[])];
}

export function readChoice(
  table: Readonly<Record<string, unknown>>,
  key: string,
  choices: readonly string[],
  where: string,
): string {
  const value = table[key];
  requireCondition(
    typeof value === "string" && choices.includes(value),
    `${where}: ${key} must be one of ${choices.join(", ")}`,
  );
  return value as string;
}

export function readTable(
  value: unknown,
  where: string,
  allowed: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  requireCondition(isRecord(value), `${where} must be a table`);
  const table = value as Record<string, unknown>;
  const unknown = Object.keys(table)
    .filter((k) => !allowed.has(k))
    .sort(compareCodePoints);
  requireCondition(
    unknown.length === 0,
    `${where}: unknown key ${unknown.join(", ")}`,
  );
  return table;
}

export function readTables(
  value: unknown,
  where: string,
  allowed: ReadonlySet<string>,
): Readonly<Record<string, unknown>>[] {
  requireCondition(Array.isArray(value), `${where} must be an array of tables`);
  return (value as unknown[]).map((entry) => readTable(entry, where, allowed));
}

export function makeSetting(spec: Omit<Setting, "render">): Setting {
  return Object.freeze({
    ...spec,
    render(context: Readonly<Record<string, string>>): SettingValue {
      return renderValue(spec.value, context);
    },
  });
}

export function makeProfile(
  spec: Omit<Profile, "aliases" | "claims">,
): Profile {
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const name of [spec.key, ...spec.registryKeys, ...spec.serviceNames]) {
    if (!seen.has(name)) {
      seen.add(name);
      aliases.push(name);
    }
  }
  return Object.freeze({
    ...spec,
    aliases: Object.freeze(aliases),
    claims(registryKey = ""): Record<string, CapabilityClaim> {
      const override = Object.hasOwn(spec.capabilityOverrides, registryKey)
        ? spec.capabilityOverrides[registryKey]!
        : {};
      return { ...spec.capabilities, ...override };
    },
  });
}

export function checkRegistry(
  profile: Profile,
  registry: Registry,
  where: string,
): void {
  if (profile.status === "candidate") {
    requireCondition(
      profile.registryKeys.length === 0,
      `${where}: a candidate covers no registry harness`,
    );
  } else {
    const unknown = profile.registryKeys.filter(
      (key) => !Object.hasOwn(registry.harnesses, key),
    );
    requireCondition(
      profile.registryKeys.length > 0 && unknown.length === 0,
      `${where}: registry_keys must name [harnesses] keys; unknown: ${unknown.join(", ")}`,
    );
    const services = new Set(profile.serviceNames);
    requireCondition(
      profile.registryKeys.every((key) => services.has(key)),
      `${where}: a registry harness key is the service name its rows carry`,
    );
    requireCondition(
      profile.settings.some((setting) => setting.group === "export"),
      `${where}: a registered profile names the settings that switch on its export`,
    );
  }
  requireCondition(
    profile.hookAdapter === "" ||
      (HOOK_ADAPTERS as readonly string[]).includes(profile.hookAdapter),
    `${where}: hook_adapter must be empty or one of ${HOOK_ADAPTERS.join(", ")}`,
  );
  requireCondition(
    profile.exporter === "" ||
      (EXPORTERS as readonly string[]).includes(profile.exporter),
    `${where}: exporter must be empty or one of ${EXPORTERS.join(", ")}`,
  );
  const regKeys = new Set(profile.registryKeys);
  const stray = Object.keys(profile.capabilityOverrides)
    .filter((surface) => !regKeys.has(surface))
    .sort(compareCodePoints);
  requireCondition(
    stray.length === 0,
    `${where}: overrides for unknown surface ${stray.join(", ")}`,
  );
}

export function checkClaim(
  profile: Profile,
  registry: Registry,
  capability: string,
  claim: CapabilityClaim,
): void {
  const where = `profile ${profile.key} ${capability}`;
  if (claim.route) {
    const rows = registry.routes.filter((row) => row["route"] === claim.route);
    const regKeys = new Set(profile.registryKeys);
    requireCondition(
      rows.some((row) => regKeys.has(String(row["harness"]))),
      `${where}: route ${claim.route} is not a registry route of this profile`,
    );
    requireCondition(
      rows[0]!["source"] !== "hooks" || claim.status === "hook",
      `${where}: route ${claim.route} comes from an activity hook, so the status is hook`,
    );
  }
  requireCondition(
    claim.status !== "hook" || profile.hookAdapter !== "",
    `${where}: a hook status needs a hook_adapter`,
  );
  const checks: readonly (readonly [string, readonly string[] | undefined])[] =
    [
      ["lacks", claim.lacks],
      ["not_applicable", claim.not_applicable],
    ];
  for (const [fieldName, signals] of checks) {
    const unrelated = (signals ?? []).filter(
      (signal) => !(registry.requires[signal] ?? []).includes(capability),
    );
    requireCondition(
      unrelated.length === 0,
      `${where}: ${fieldName} ${unrelated.join(", ")}, which does not require it`,
    );
  }
}

export function validateProfiles(
  profiles: readonly Profile[],
  registry: Registry,
): void {
  const counts = new Map<string, number>();
  for (const profile of profiles) {
    for (const alias of profile.aliases) {
      counts.set(alias, (counts.get(alias) ?? 0) + 1);
    }
  }
  const repeated = Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
    .sort(compareCodePoints);
  requireCondition(
    repeated.length === 0,
    `harness profiles: ${repeated.join(", ")} name more than one`,
  );
  const covered = new Set<string>();
  for (const profile of profiles) {
    if (profile.status === "registered") {
      for (const key of profile.registryKeys) covered.add(key);
    }
  }
  const uncovered = Object.keys(registry.harnesses).filter(
    (harness) => !covered.has(harness),
  );
  requireCondition(
    uncovered.length === 0,
    `harness profiles: no registered profile for ${uncovered.join(", ")}`,
  );
}
