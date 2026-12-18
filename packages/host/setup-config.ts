/**
 * Config creation, upgrade migration, diffing, and atomic writing for `setup`.
 * Ported from `src/agent_introspection/host/setup.py`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  ConfigurationError,
  DEFAULT_HARNESSES,
  defaultConfigPath,
  parseConfig,
  requireHost,
  retiredPaths,
  type AppConfig,
} from "../core/config";
import {
  atomicWrite,
  backupFile,
  ConfigFileError,
  NEW_FILE_MODE,
  removeTomlKeys,
  updateTable,
  type ConfigValues,
} from "../core/config-writers";
import { parseToml, TomlParseError } from "../core/toml";
import { enabledHarnesses, loadRegistry } from "../facts/registry";
import { ompPluginInstalled } from "./harness-config";
import { unifiedDiff } from "./setup-diff";
import {
  normalizeSetupOptions,
  SetupError,
  type NormalizedSetupOptions,
  type SetupOptions,
  type WriteConfigReport,
} from "./setup-types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function expandHome(inputPath: string, home: string): string {
  if (inputPath === "~") return home;
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(home, inputPath.slice(2));
  }
  return inputPath;
}

function compactValues(
  entries: Readonly<Record<string, unknown>>,
): ConfigValues {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== null && value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function nonEmptyList(values: readonly string[] | null): string[] | null {
  return values !== null && values.length > 0 ? [...values] : null;
}

function settingsFromOptions(
  options: NormalizedSetupOptions,
): Record<string, ConfigValues> {
  const tables: Record<string, ConfigValues> = {
    signoz: compactValues({
      clickhouse_url: options.clickhouseUrl,
      clickhouse_user: options.clickhouseUser,
      clickhouse_password_command: nonEmptyList(
        options.clickhousePasswordCommand,
      ),
      otlp_endpoint: options.otlpEndpoint,
      allow_remote_clickhouse: options.allowRemoteClickhouse ? true : null,
    }),
    harnesses: compactValues({ enabled: nonEmptyList(options.harnesses) }),
    labels: compactValues({
      typesafe_key_command: nonEmptyList(options.typesafeKeyCommand),
    }),
    dashboard: compactValues({ port: options.dashboardPort }),
  };
  const nonEmpty: Record<string, ConfigValues> = {};
  for (const [table, values] of Object.entries(tables)) {
    if (Object.keys(values).length > 0) nonEmpty[table] = values;
  }
  return nonEmpty;
}

function maybeMoveDashboardUrl(
  document: Readonly<Record<string, unknown>>,
  options: NormalizedSetupOptions,
  notes: string[],
): NormalizedSetupOptions {
  const dashboard = document["dashboard"];
  const signoz = document["signoz"];
  const moved = isRecord(dashboard) ? dashboard["clickhouse_url"] : null;
  const hasUrl = isRecord(signoz) && Object.hasOwn(signoz, "clickhouse_url");
  if (typeof moved === "string" && options.clickhouseUrl === null && !hasUrl) {
    notes.push("[dashboard] clickhouse_url moved to [signoz] clickhouse_url");
    return { ...options, clickhouseUrl: moved };
  }
  return options;
}

function maybeKeepOmp(
  document: Readonly<Record<string, unknown>>,
  options: NormalizedSetupOptions,
  home: string,
  notes: string[],
): NormalizedSetupOptions {
  const harnesses = document["harnesses"];
  const unset = !(isRecord(harnesses) && Object.hasOwn(harnesses, "enabled"));
  if (
    Object.keys(document).length > 0 &&
    unset &&
    options.harnesses === null &&
    ompPluginInstalled(home)
  ) {
    notes.push(
      "omp kept: its plugin is installed, and omp is no longer enabled by default",
    );
    return { ...options, harnesses: [...DEFAULT_HARNESSES, "oh-my-pi"] };
  }
  return options;
}

function upgradedOptions(
  document: Readonly<Record<string, unknown>>,
  options: NormalizedSetupOptions,
  home: string,
): readonly [NormalizedSetupOptions, string[]] {
  const notes: string[] = [];
  let next = maybeMoveDashboardUrl(document, options, notes);
  next = maybeKeepOmp(document, next, home, notes);
  return [next, notes];
}

function transformConfigText(
  before: string,
  options: NormalizedSetupOptions,
  home: string,
): {
  readonly text: string;
  readonly config: AppConfig;
  readonly retired: readonly (readonly string[])[];
  readonly notes: string[];
} {
  const document = parseToml(before);
  const [upgraded, notes] = upgradedOptions(document, options, home);
  const retired = retiredPaths(document);
  let text = before;
  if (retired.length > 0) {
    text = removeTomlKeys(text, retired);
  }
  for (const [table, values] of Object.entries(settingsFromOptions(upgraded))) {
    text = updateTable(text, "toml", table, values).text;
  }
  const config = parseConfig(parseToml(text));
  requireHost(
    config,
    "setup installs the SigNoz host's facts store and schedule",
  );
  enabledHarnesses(loadRegistry(), config.harnessesEnabled);
  return { text, config, retired, notes };
}

function transformOrThrow(
  path: string,
  before: string,
  options: NormalizedSetupOptions,
  home: string,
): ReturnType<typeof transformConfigText> {
  try {
    return transformConfigText(before, options, home);
  } catch (error) {
    if (
      error instanceof ConfigFileError ||
      error instanceof TomlParseError ||
      error instanceof ConfigurationError
    ) {
      throw new SetupError("config", `${path}: ${error.message}`);
    }
    throw error;
  }
}

function persistConfigOrThrow(path: string, text: string): string | null {
  try {
    const existed = existsSync(path);
    const mode = existed ? statSync(path).mode & 0o777 : NEW_FILE_MODE;
    const backup = existed ? backupFile(path) : null;
    atomicWrite(path, text, mode);
    return backup;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SetupError("config", `${path}: ${detail}`);
  }
}

function configAction(
  changed: boolean,
  before: string,
): WriteConfigReport["action"] {
  if (!changed) return "unchanged";
  return before ? "change" : "add";
}

/** Validate, migrate, diff, and (unless dry-run) atomically write the setup config file. */
export function writeConfig(
  rawOptions: SetupOptions = {},
): readonly [AppConfig, WriteConfigReport] {
  const options = normalizeSetupOptions(rawOptions);
  const home = options.home ?? options.scheduler.home ?? homedir();
  const path = resolve(
    options.configPath !== null
      ? expandHome(options.configPath, home)
      : defaultConfigPath(),
  );
  const existed = existsSync(path);
  const before = existed ? readFileSync(path, "utf8") : "";
  const transformed = transformOrThrow(path, before, options, home);
  const changed = transformed.text !== before || !existed;
  const backup =
    changed && !options.dryRun
      ? persistConfigOrThrow(path, transformed.text)
      : null;
  const report: WriteConfigReport = {
    path,
    action: configAction(changed, before),
    backup,
    diff: unifiedDiff(before, transformed.text, path),
    harnesses: [...transformed.config.harnessesEnabled],
    retired_removed: transformed.retired.map((item) => item.join(".")),
    notes: transformed.notes,
  };
  return [transformed.config, report];
}
