import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { collectorEndpoint } from "../core/config";
import { readTable } from "../core/config-writers";
import {
  cliCommand,
  resolveStrictFalse,
  shellPath,
  shownPath,
  shownValue,
} from "./doctor-harness-format";
import {
  check,
  deepEqual,
  errorTypeName,
  MISSING,
  worst,
  type Check,
  type HarnessContext,
  type HarnessProbes,
  type LoadedFile,
} from "./doctor-harness-types";
import {
  configPaths as profileConfigPaths,
  equivalentTransport,
  exportContext,
  type ConfigFile,
  type Profile,
  type Setting,
} from "./profiles";
import { resolveEffectiveHarnessEndpoint } from "./telemetry-install-proxy";

export interface SettingCheckResult {
  readonly key: string;
  readonly status: string;
  readonly detail: string;
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const item of paths) {
    const key = resolveStrictFalse(item);
    if (!seen.has(key)) seen.set(key, item);
  }
  return Array.from(seen.values());
}

export function configPaths(spec: ConfigFile, probes: HarnessProbes): string[] {
  return uniquePaths(profileConfigPaths(spec, probes.environ, probes.home, []));
}

function isSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function loadFile(spec: ConfigFile, filePath: string): LoadedFile {
  if (!existsSync(filePath) && !isSymlink(filePath)) {
    return { spec, path: filePath, document: {}, table: {}, error: MISSING };
  }
  try {
    const text = readFileSync(filePath, "utf8");
    const document = readTable(text, spec.format, "");
    const table = readTable(text, spec.format, spec.table);
    return { spec, path: filePath, document, table, error: "" };
  } catch (error) {
    return {
      spec,
      path: filePath,
      document: {},
      table: {},
      error: errorTypeName(error),
    };
  }
}

export function loadFiles(
  profile: Profile,
  context: HarnessContext,
): LoadedFile[] {
  const loaded: LoadedFile[] = [];
  for (const spec of profile.configFiles) {
    for (const filePath of configPaths(spec, context.probes)) {
      loaded.push(loadFile(spec, filePath));
    }
  }
  return loaded;
}

export function filesCheck(
  profile: Profile,
  files: readonly LoadedFile[],
  probes: HarnessProbes,
  configPath?: string | null,
): Check {
  const found = files
    .filter((item) => !item.error)
    .map((item) => shownPath(item.path, probes.home));
  const broken = files
    .filter((item) => item.error && item.error !== MISSING)
    .map((item) => `${shownPath(item.path, probes.home)} (${item.error})`);
  const missingFiles = files
    .filter((item) => item.error === MISSING)
    .map((item) => `at ${shownPath(item.path, probes.home)}`);
  const missingSpecs = profile.configFiles
    .filter((spec) => !files.some((item) => item.spec.id === spec.id))
    .map((spec) => `for ${spec.id} (${spec.paths.join(" or ")})`);
  const absent = [...missingFiles, ...missingSpecs];
  if (broken.length > 0) {
    return check(
      "config_files",
      "fail",
      `cannot be read: ${broken.join("; ")}`,
      "fix the file (its syntax, or a settings key that is not a table), then rerun doctor",
      { files: found },
    );
  }
  if (absent.length > 0) {
    return check(
      "config_files",
      "fail",
      `no file ${absent.join("; ")}`,
      cliCommand(`harness configure ${profile.key}`, configPath),
      { files: found },
    );
  }
  return check("config_files", "pass", `read ${found.join(", ")}`, "", {
    files: found,
  });
}

export function settingResult(
  profile: Profile,
  setting: Setting,
  table: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
): SettingCheckResult {
  const expected = setting.render(context);
  const present = Object.hasOwn(table, setting.key);
  const actual = present ? table[setting.key] : undefined;
  if (present && deepEqual(actual, expected)) {
    return { key: setting.key, status: "pass", detail: "matches" };
  }
  const transport = equivalentTransport(profile, setting, table, context);
  if (transport !== null) {
    return {
      key: setting.key,
      status: "pass",
      detail: `satisfied (${transport})`,
    };
  }
  const status = setting.value === "{service_name}" ? "warn" : "fail";
  if (!present) {
    return { key: setting.key, status, detail: "missing" };
  }
  return {
    key: setting.key,
    status,
    detail: `is ${shownValue(actual)}, expected ${shownValue(expected)}`,
  };
}

function settingsDetail(results: readonly SettingCheckResult[]): string {
  const groups = new Map<string, string[]>();
  for (const item of results) {
    if (item.detail.startsWith("is ")) {
      const list = groups.get("different") ?? [];
      list.push(`${item.key} (${item.detail})`);
      groups.set("different", list);
    } else {
      const list = groups.get(item.detail) ?? [];
      list.push(item.key);
      groups.set(item.detail, list);
    }
  }
  const matched = groups.get("matches") ?? [];
  groups.delete("matches");
  const parts: string[] = [];
  if (matched.length > 0) parts.push(`${matched.length} match`);
  for (const [label, keys] of groups.entries()) {
    parts.push(`${label}: ${keys.join(", ")}`);
  }
  return parts.join("; ") || "no managed export settings";
}

function configureFix(
  profile: Profile,
  item: LoadedFile,
  probes: HarnessProbes,
  configPath?: string | null,
): string {
  const root =
    item.spec.roots === "each"
      ? ` --root ${shellPath(dirname(item.path), probes.home)}`
      : "";
  return cliCommand(`harness configure ${profile.key}${root}`, configPath);
}

export function exportCheck(
  profile: Profile,
  item: LoadedFile,
  context: HarnessContext,
): Check {
  const effectiveEndpoint = resolveEffectiveHarnessEndpoint(
    collectorEndpoint(context.config),
    context.probes.home,
    context.probes.environ,
  );
  const rendering = exportContext(profile, effectiveEndpoint);
  const results = profile.settings
    .filter(
      (setting) => setting.file === item.spec.id && setting.group === "export",
    )
    .map((setting) => settingResult(profile, setting, item.table, rendering));
  const status = worst(results.map((result) => result.status));
  const displayPath = shownPath(item.path, context.probes.home);
  const where = item.spec.roots === "each" ? `${displayPath}: ` : "";
  return check(
    "export_settings",
    status,
    where + settingsDetail(results),
    status === "pass"
      ? ""
      : configureFix(profile, item, context.probes, context.configPath),
    { path: displayPath, settings: results },
  );
}

export function exportChecks(
  profile: Profile,
  files: readonly LoadedFile[],
  context: HarnessContext,
): Check[] {
  return files
    .filter((item) => !item.error)
    .map((item) => exportCheck(profile, item, context));
}
