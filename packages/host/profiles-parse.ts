/**
 * Document-to-Profile parser for harness profile TOML structures.
 */

import {
  CAPABILITY_IDS,
  STATUSES as CAPABILITY_STATUSES,
  type CapabilityClaim,
} from "../facts/capabilities";
import type { Registry } from "../facts/registry";
import {
  ProfileError,
  TEMPLATES,
  TEMPLATE_RE,
  compareCodePoints,
  isRecord,
  type ConfigFile,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles-paths";
import {
  FILE_FORMATS,
  PROFILE_STATUSES,
  ROOT_MODES,
  SCHEMA,
  SETTING_GROUPS,
  checkClaim,
  checkRegistry,
  makeProfile,
  makeSetting,
  readChoice,
  readOptionalText,
  readTable,
  readTables,
  readText,
  readTexts,
  requireCondition,
} from "./profiles-validate";

const PROFILE_KEYS = new Set<string>([
  "schema",
  "key",
  "title",
  "status",
  "registry_keys",
  "service_names",
  "binary",
  "version_args",
  "verified_versions",
  "hook_adapter",
  "exporter",
  "sources",
  "config_file",
  "setting",
  "capabilities",
  "capability_overrides",
]);
const CONFIG_FILE_KEYS = new Set<string>([
  "id",
  "paths",
  "format",
  "table",
  "roots",
  "home_globs",
]);
const SETTING_KEYS = new Set<string>([
  "file",
  "key",
  "value",
  "group",
  "purpose",
]);
const CLAIM_KEYS = new Set<string>([
  "status",
  "route",
  "evidence",
  "lacks",
  "not_applicable",
]);
const CAPABILITY_ID_SET = new Set<string>(CAPABILITY_IDS);
const TEMPLATE_SET = new Set<string>(TEMPLATES);

function parseConfigFiles(
  value: unknown,
  where: string,
): readonly ConfigFile[] {
  const files: ConfigFile[] = [];
  for (const entry of readTables(
    value,
    `${where} config_file`,
    CONFIG_FILE_KEYS,
  )) {
    const id = readText(entry, "id", `${where} config_file`);
    const label = `${where} config_file ${id}`;
    requireCondition(
      files.every((item) => item.id !== id),
      `${label}: duplicate id`,
    );
    const config: ConfigFile = Object.freeze({
      id,
      paths: readTexts(entry, "paths", label),
      format: readChoice(entry, "format", FILE_FORMATS, label),
      table: readOptionalText(entry, "table", label),
      roots: readChoice(entry, "roots", ROOT_MODES, label),
      homeGlobs: Object.hasOwn(entry, "home_globs")
        ? readTexts(entry, "home_globs", label, true)
        : [],
    });
    requireCondition(
      config.format !== "dotenv" || config.table === "",
      `${label}: a dotenv file has no tables`,
    );
    requireCondition(
      config.roots === "each" || config.homeGlobs.length === 0,
      `${label}: home_globs needs roots = each`,
    );
    files.push(config);
  }
  return files;
}

function parseSettingValue(value: unknown, where: string): SettingValue {
  if (isRecord(value)) {
    const out: Record<string, SettingValue> = {};
    for (const [k, item] of Object.entries(value)) {
      out[k] = parseSettingValue(item, `${where}.${k}`);
    }
    return out;
  }
  const isValidScalar =
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isInteger(value));
  requireCondition(
    isValidScalar,
    `${where}: value must be text, a boolean, an integer, or a table of them`,
  );
  if (typeof value === "string") {
    const unknown = new Set<string>();
    for (const match of value.matchAll(TEMPLATE_RE)) {
      const name = match[1]!;
      if (!TEMPLATE_SET.has(name)) unknown.add(name);
    }
    if (unknown.size > 0) {
      const list = Array.from(unknown).sort(compareCodePoints).join(", ");
      throw new ProfileError(
        `${where}: unknown placeholder ${list}; known: ${TEMPLATES.join(", ")}`,
      );
    }
  }
  return value as SettingValue;
}

function parseSettings(
  value: unknown,
  configFiles: readonly ConfigFile[],
  where: string,
): readonly Setting[] {
  const fileIds = configFiles.map((c) => c.id).sort(compareCodePoints);
  const settings: Setting[] = [];
  for (const entry of readTables(value, `${where} setting`, SETTING_KEYS)) {
    const key = readText(entry, "key", `${where} setting`);
    const label = `${where} setting ${key}`;
    const fileId = readChoice(entry, "file", fileIds, label);
    requireCondition(
      settings.every((item) => item.file !== fileId || item.key !== key),
      `${label}: set twice in ${fileId}`,
    );
    requireCondition(
      Object.hasOwn(entry, "value"),
      `${label}: value is required`,
    );
    settings.push(
      makeSetting({
        file: fileId,
        key,
        value: parseSettingValue(entry["value"], label),
        group: readChoice(entry, "group", SETTING_GROUPS, label),
        purpose: readText(entry, "purpose", label),
      }),
    );
  }
  return settings;
}

function parseClaim(value: unknown, where: string): CapabilityClaim {
  const table = readTable(value, where, CLAIM_KEYS);
  return Object.freeze({
    status: readChoice(table, "status", CAPABILITY_STATUSES, where),
    evidence: readText(table, "evidence", where),
    route: readOptionalText(table, "route", where),
    lacks: readTexts(table, "lacks", where, true),
    not_applicable: readTexts(table, "not_applicable", where, true),
  });
}

function parseClaims(
  value: unknown,
  where: string,
  complete: boolean,
): Record<string, CapabilityClaim> {
  const table = readTable(value, where, CAPABILITY_ID_SET);
  if (complete) {
    const absent = CAPABILITY_IDS.filter((id) => !Object.hasOwn(table, id));
    requireCondition(
      absent.length === 0,
      `${where}: no claim for ${absent.join(", ")}`,
    );
  }
  const claims: Record<string, CapabilityClaim> = {};
  for (const capability of CAPABILITY_IDS) {
    if (Object.hasOwn(table, capability)) {
      claims[capability] = parseClaim(
        table[capability],
        `${where}.${capability}`,
      );
    }
  }
  return claims;
}

function parseOverrides(
  value: unknown,
  where: string,
): Record<string, Record<string, CapabilityClaim>> {
  requireCondition(
    isRecord(value),
    `${where}: capability_overrides must be a table`,
  );
  const out: Record<string, Record<string, CapabilityClaim>> = {};
  for (const [surface, rawClaims] of Object.entries(
    value as Record<string, unknown>,
  )) {
    out[surface] = parseClaims(
      rawClaims,
      `${where} capability_overrides.${surface}`,
      false,
    );
  }
  return out;
}

export function parseProfile(
  document: Readonly<Record<string, unknown>>,
  registry: Registry,
  where = "profile",
): Profile {
  requireCondition(
    document["schema"] === SCHEMA,
    `${where}: schema must be ${SCHEMA}`,
  );
  readTable(document, where, PROFILE_KEYS);
  const configFiles = parseConfigFiles(document["config_file"] ?? [], where);
  const profile = makeProfile({
    key: readText(document, "key", where),
    title: readText(document, "title", where),
    status: readChoice(document, "status", PROFILE_STATUSES, where),
    registryKeys: readTexts(document, "registry_keys", where, true),
    serviceNames: readTexts(document, "service_names", where),
    binary: readText(document, "binary", where),
    versionArgs: readTexts(document, "version_args", where, true),
    verifiedVersions: readTexts(document, "verified_versions", where),
    hookAdapter: readOptionalText(document, "hook_adapter", where),
    exporter: readOptionalText(document, "exporter", where),
    capabilities: parseClaims(
      document["capabilities"],
      `${where} capabilities`,
      true,
    ),
    sources: readTexts(document, "sources", where, true),
    configFiles,
    settings: parseSettings(document["setting"] ?? [], configFiles, where),
    capabilityOverrides: parseOverrides(
      document["capability_overrides"] ?? {},
      where,
    ),
  });
  checkRegistry(profile, registry, where);
  for (const surface of ["", ...Object.keys(profile.capabilityOverrides)]) {
    for (const [capability, claim] of Object.entries(profile.claims(surface))) {
      checkClaim(profile, registry, capability, claim);
    }
  }
  return profile;
}
