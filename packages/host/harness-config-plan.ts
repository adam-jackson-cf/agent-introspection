/**
 * Target resolution, value redaction, diff planning, and atomic config writing
 * for `harness configure`.
 * Ported from `src/agent_introspection/host/harness_config.py`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  atomicWrite,
  backup,
  ConfigFileError,
  NEW_FILE_MODE,
  readTable,
  updateTable,
} from "../core/config-writers";
import {
  deepEqual,
  isPlainRecord,
  resolveStrictFalse,
  shownText,
} from "./doctor-harness";
import {
  configPaths,
  equivalentTransport,
  expandConfigPath,
  resolveProfile,
  type ConfigFile,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles";
import type { OmpProgram } from "./telemetry-install";

const SHOWN_PARTS = new Set(["otlp-http", "otlp-grpc", "endpoint", "protocol"]);
const NOT_SHOWN = "(not shown)";

export interface ConfigureOptions {
  readonly dryRun?: boolean | undefined;
  readonly promptExport?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly roots?: readonly string[] | undefined;
  readonly configPath?: string | null | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface SettingChange {
  readonly key: string;
  readonly group: string;
  readonly action: string;
  readonly old: unknown;
  readonly new: unknown;
  readonly transport?: string;
  readonly opt_in?: boolean;
  readonly on?: boolean;
}

export interface ConfiguredFileResult {
  readonly id: string;
  readonly path: string;
  readonly format: string;
  readonly table: string;
  readonly exists: boolean;
  readonly written: boolean;
  readonly backup: string | null;
  readonly notes: string[];
  readonly changes: SettingChange[];
}

interface FilePlan {
  readonly changes: SettingChange[];
  readonly updates: Record<string, SettingValue>;
}

function isDir(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function rootFile(
  root: string,
  configFile: ConfigFile,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const directory = expandConfigPath(root, env, home);
  if (directory === null || !isDir(directory)) {
    throw new Error(`--root ${root} is not a directory`);
  }
  const firstPath = configFile.paths[0] ?? "";
  return join(directory, basename(firstPath));
}

export function configTargets(
  configFile: ConfigFile,
  roots: readonly string[] = [],
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly home?: string | undefined;
  },
): string[] {
  const env = options?.env ?? process.env;
  const home = options?.home ?? homedir();
  const extras = roots.map((root) => rootFile(root, configFile, env, home));
  const chosen = configPaths(configFile, env, home, extras);
  if (chosen.length === 0) {
    throw new Error(
      `${configFile.id}: no path to configure; set a variable in ` +
        configFile.paths.join(", "),
    );
  }
  const deduped: string[] = [];
  for (const item of chosen) {
    const resolved = resolveStrictFalse(item);
    if (!deduped.includes(resolved)) deduped.push(resolved);
  }
  return deduped;
}

/** Redact unmanaged table keys and credentials before returning config diffs. */
export function shownConfigValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SHOWN_PARTS.has(key) ? shownConfigValue(item) : NOT_SHOWN;
    }
    return out;
  }
  if (Array.isArray(value)) return value.map(shownConfigValue);
  if (typeof value === "string") return shownText(value);
  return value;
}

function planSettingChange(
  profile: Profile,
  setting: Setting,
  current: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
  options: ConfigureOptions,
): readonly [SettingChange, SettingValue] {
  const wanted = setting.render(context);
  const present = Object.hasOwn(current, setting.key);
  const oldVal = present ? current[setting.key] : null;
  const shownOld = shownConfigValue(oldVal);
  const shownNew = shownConfigValue(wanted);
  const transport = equivalentTransport(profile, setting, current, context);

  const base = { key: setting.key, group: setting.group, old: shownOld };
  if (setting.group === "prompt_export" && !options.promptExport) {
    return [
      {
        ...base,
        action: "unchanged",
        new: shownOld,
        opt_in: true,
        on: present && deepEqual(oldVal, wanted),
      },
      wanted,
    ];
  }
  if (!present) return [{ ...base, action: "add", new: shownNew }, wanted];
  if (deepEqual(oldVal, wanted)) {
    return [{ ...base, action: "unchanged", new: shownNew }, wanted];
  }
  if (transport !== null && !options.force) {
    return [{ ...base, action: "satisfied", new: shownOld, transport }, wanted];
  }
  return [{ ...base, action: "change", new: shownNew }, wanted];
}

function planFileChanges(
  profile: Profile,
  configFile: ConfigFile,
  current: Readonly<Record<string, unknown>>,
  options: ConfigureOptions,
  context: Readonly<Record<string, string>>,
): FilePlan {
  const changes: SettingChange[] = [];
  const updates: Record<string, SettingValue> = {};
  for (const setting of profile.settings) {
    if (setting.file !== configFile.id) continue;
    const [change, wanted] = planSettingChange(
      profile,
      setting,
      current,
      context,
      options,
    );
    changes.push(change);
    if (change.action === "add" || change.action === "change") {
      updates[setting.key] = wanted;
    }
  }
  return { changes, updates };
}

function readOriginalFile(targetPath: string): string | null {
  if (!existsSync(targetPath)) return null;
  if (!isFile(targetPath)) throw new Error(`${targetPath} is not a file`);
  return readFileSync(targetPath, "utf8");
}

export function configureFile(
  profile: Profile,
  configFile: ConfigFile,
  targetPath: string,
  options: ConfigureOptions,
  context: Readonly<Record<string, string>>,
): ConfiguredFileResult {
  const original = readOriginalFile(targetPath);
  const text = original ?? "";
  let plan: FilePlan;
  let updatedText = text;
  let notes: readonly string[] = [];
  try {
    const current = readTable(text, configFile.format, configFile.table);
    plan = planFileChanges(profile, configFile, current, options, context);
    if (Object.keys(plan.updates).length > 0) {
      const updated = updateTable(
        text,
        configFile.format,
        configFile.table,
        plan.updates,
      );
      updatedText = updated.text;
      notes = updated.notes;
    }
  } catch (error) {
    if (error instanceof ConfigFileError) {
      throw new Error(`${targetPath}: ${error.message}`, { cause: error });
    }
    throw error;
  }
  const write = Object.keys(plan.updates).length > 0 && !options.dryRun;
  let backupPath: string | null = null;
  if (write) {
    const mode =
      original !== null ? statSync(targetPath).mode & 0o777 : NEW_FILE_MODE;
    backupPath = original !== null ? backup(targetPath) : null;
    atomicWrite(targetPath, updatedText, mode);
  }
  return {
    id: configFile.id,
    path: targetPath,
    format: configFile.format,
    table: configFile.table,
    exists: original !== null,
    written: write,
    backup: backupPath,
    notes: [...notes],
    changes: plan.changes,
  };
}

function anyActionChanged(items: readonly unknown[]): boolean {
  return items.some((item) => {
    if (!isPlainRecord(item)) return false;
    const action = item["action"];
    return action !== undefined && action !== null && action !== "unchanged";
  });
}

export function hooksChanged(
  hooks: Readonly<Record<string, unknown>>,
): boolean {
  const runtime = Array.isArray(hooks["runtime"]) ? hooks["runtime"] : [];
  const settings = Array.isArray(hooks["settings"]) ? hooks["settings"] : [];
  const plugin = isPlainRecord(hooks["plugin"]) ? [hooks["plugin"]] : [];
  return anyActionChanged([...runtime, ...settings, ...plugin]);
}

export function nextSteps(profile: Profile, changed: boolean): string[] {
  if (!changed) return [];
  return [
    `Restart running ${profile.title} sessions: they read these settings at start.`,
  ];
}

export function registeredProfile(name: string): Profile {
  const profile = resolveProfile(name);
  if (profile.status !== "registered") {
    throw new Error(
      `${profile.key} is a candidate producer, not a harness: it must first be added ` +
        "as a harness. Draft its profile with `agent-introspection producers profile " +
        `<service>\` and preview the parity cost with \`agent-introspection harness ` +
        `impact ${profile.key}\``,
    );
  }
  return profile;
}
