/**
 * Claude Code and Antigravity CLI (AGY) hook wiring.
 * Ported from `src/agent_introspection/host/telemetry_install.py`.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  atomicWrite,
  backup,
  NEW_FILE_MODE,
  renderJson,
} from "../core/config-writers";
import {
  AGY_OTEL_HOOK_EVENTS,
  AGY_OTEL_PLUGIN_DIR,
  AGY_OTEL_SETTINGS,
  CLAUDE_HOOK_EVENTS,
} from "./runtime-constants";
import {
  HOOK_TIMEOUT_SECONDS,
  isRegularFile,
  safeRealpath,
  shlexQuote,
  TelemetryInstallError,
  writeManagedFile,
  type ManagedFileResult,
} from "./telemetry-install-types";

export interface ClaudeHookResult {
  readonly path: string;
  readonly action: string;
  readonly backup: string | null;
  readonly events: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configFlag(configPath?: string | null): string {
  return configPath ? ` --config ${shlexQuote(configPath)}` : "";
}

export function relayClaudeCommand(
  runtime: string,
  relayPath: string,
  event: string,
  configPath?: string | null,
): string {
  return `${shlexQuote(runtime)} ${shlexQuote(relayPath)} hook claude-code ${event}${configFlag(configPath)}`;
}

export function relayAgyCommand(
  runtime: string,
  relayPath: string,
  event: string,
  configPath?: string | null,
): string {
  return `${shlexQuote(runtime)} ${shlexQuote(relayPath)} hook agy ${event}${configFlag(configPath)}`;
}

export function relayAgyStatuslineCommand(
  runtime: string,
  relayPath: string,
  configPath?: string | null,
): string {
  return `${shlexQuote(runtime)} ${shlexQuote(relayPath)} statusline agy${configFlag(configPath)}`;
}

export function isManagedClaudeEntry(entry: unknown): boolean {
  if (!isPlainRecord(entry) || !Array.isArray(entry["hooks"])) return false;
  const commands: unknown[] = [];
  for (const hook of entry["hooks"]) {
    if (isPlainRecord(hook)) commands.push(hook["command"]);
  }
  return (
    commands.length > 0 &&
    commands.every(
      (text) =>
        typeof text === "string" &&
        text.includes("relay.mjs") &&
        text.includes(" hook claude-code "),
    )
  );
}

function loadClaudeSettings(
  settingsPath: string,
): readonly [string | null, Record<string, unknown>] {
  if (!isRegularFile(settingsPath)) return [null, {}];
  const before = readFileSync(settingsPath, "utf8");
  let parsed: unknown;
  try {
    parsed = before.trim() ? JSON.parse(before) : {};
  } catch {
    throw new TelemetryInstallError(`${settingsPath} is not valid JSON`);
  }
  if (!isPlainRecord(parsed)) {
    throw new TelemetryInstallError(`${settingsPath} must hold a JSON object`);
  }
  return [before, parsed];
}

function stripManagedClaudeHooks(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.hasOwn(settings, "hooks")) settings["hooks"] = {};
  const hooksTable = settings["hooks"];
  if (!isPlainRecord(hooksTable)) {
    throw new TelemetryInstallError("settings.hooks must be an object");
  }
  for (const event of Object.keys(hooksTable)) {
    const entries = hooksTable[event];
    if (!Array.isArray(entries)) {
      throw new TelemetryInstallError(`settings.hooks.${event} must be a list`);
    }
    const kept = entries.filter((entry) => !isManagedClaudeEntry(entry));
    if (kept.length > 0) hooksTable[event] = kept;
    else delete hooksTable[event];
  }
  return hooksTable;
}

function persistJsonSettings(
  settingsPath: string,
  before: string | null,
  after: string,
  backedUp: ReadonlySet<string>,
): string | null {
  const mode =
    before !== null ? statSync(settingsPath).mode & 0o777 : NEW_FILE_MODE;
  const fresh = before !== null && !backedUp.has(safeRealpath(settingsPath));
  const backupPath = fresh ? backup(settingsPath) : null;
  atomicWrite(settingsPath, after, mode);
  return backupPath;
}

function writeClaudeSettings(
  settingsPath: string,
  before: string | null,
  settings: Record<string, unknown>,
  options?: {
    dryRun?: boolean | undefined;
    backedUp?: ReadonlySet<string> | undefined;
  },
): ClaudeHookResult {
  const events = Object.keys(CLAUDE_HOOK_EVENTS);
  const after = renderJson(settings, before ?? "");
  if (after === (before ?? "")) {
    return { path: settingsPath, action: "unchanged", backup: null, events };
  }
  const backupPath = options?.dryRun
    ? null
    : persistJsonSettings(
        settingsPath,
        before,
        after,
        options?.backedUp ?? new Set<string>(),
      );
  return {
    path: settingsPath,
    action: before === null ? "add" : "change",
    backup: backupPath,
    events,
  };
}

export function wireClaudeRelayHooks(
  settingsPath: string,
  runtime: string,
  relayPath: string,
  options?: {
    configPath?: string | null | undefined;
    dryRun?: boolean | undefined;
    backedUp?: ReadonlySet<string> | undefined;
  },
): ClaudeHookResult {
  const [before, settings] = loadClaudeSettings(settingsPath);
  const hooksTable = stripManagedClaudeHooks(settings);
  for (const [event, matcher] of Object.entries(CLAUDE_HOOK_EVENTS)) {
    const hookEntry = {
      type: "command",
      command: relayClaudeCommand(
        runtime,
        relayPath,
        event,
        options?.configPath,
      ),
      timeout: HOOK_TIMEOUT_SECONDS,
    };
    const entry: Record<string, unknown> =
      matcher !== null
        ? { matcher, hooks: [hookEntry] }
        : { hooks: [hookEntry] };
    const existing = hooksTable[event];
    if (Array.isArray(existing)) existing.push(entry);
    else hooksTable[event] = [entry];
  }
  return writeClaudeSettings(settingsPath, before, settings, {
    dryRun: options?.dryRun,
    backedUp: options?.backedUp,
  });
}

export function removeClaudeRelayHooks(
  settingsPath: string,
  options?: { dryRun?: boolean | undefined },
): ClaudeHookResult {
  const [before, settings] = loadClaudeSettings(settingsPath);
  const hooksTable = stripManagedClaudeHooks(settings);
  if (Object.keys(hooksTable).length === 0) delete settings["hooks"];
  const hasContent = Object.keys(settings).length > 0 || before !== null;
  const after = hasContent ? renderJson(settings, before ?? "") : "";
  if (after === (before ?? "")) {
    return {
      path: settingsPath,
      action: "unchanged",
      backup: null,
      events: [],
    };
  }
  const backupPath = options?.dryRun
    ? null
    : persistJsonSettings(settingsPath, before, after, new Set<string>());
  return {
    path: settingsPath,
    action: "remove",
    backup: backupPath,
    events: [],
  };
}

function buildAgyHooksTable(
  runtime: string,
  relayPath: string,
  configPath?: string | null,
): Record<string, unknown> {
  const agyHooks: Record<string, unknown> = {};
  for (const event of AGY_OTEL_HOOK_EVENTS) {
    const cmd = {
      type: "command",
      command: relayAgyCommand(runtime, relayPath, event, configPath),
      timeout: HOOK_TIMEOUT_SECONDS,
    };
    agyHooks[event] =
      event === "PreToolUse" || event === "PostToolUse"
        ? [{ matcher: "*", hooks: [cmd] }]
        : [cmd];
  }
  return agyHooks;
}

function readExistingJsonObject(filePath: string): Record<string, unknown> {
  if (!isRegularFile(filePath)) return {};
  const text = readFileSync(filePath, "utf8");
  if (!text.trim()) return {};
  const parsed: unknown = JSON.parse(text);
  return isPlainRecord(parsed) ? parsed : {};
}

export function wireAgyRelayHooks(
  home: string,
  runtime: string,
  relayPath: string,
  options?: {
    configPath?: string | null | undefined;
    dryRun?: boolean | undefined;
  },
): ManagedFileResult[] {
  const dryRun = options?.dryRun ?? false;
  const pluginDir = join(home, AGY_OTEL_PLUGIN_DIR);
  const agyHooks = buildAgyHooksTable(runtime, relayPath, options?.configPath);
  const settingsPath = join(home, AGY_OTEL_SETTINGS);
  const doc = readExistingJsonObject(settingsPath);
  doc["statusLine"] = {
    type: "command",
    command: relayAgyStatuslineCommand(runtime, relayPath, options?.configPath),
    stack_with_default: true,
  };
  return [
    writeManagedFile(
      join(pluginDir, "plugin.json"),
      `${JSON.stringify({ name: "agy-otel" }, null, 2)}\n`,
      0o644,
      { dryRun },
    ),
    writeManagedFile(
      join(pluginDir, "hooks.json"),
      `${JSON.stringify({ "agy-otel": agyHooks }, null, 2)}\n`,
      0o644,
      { dryRun },
    ),
    writeManagedFile(settingsPath, `${JSON.stringify(doc, null, 2)}\n`, 0o600, {
      dryRun,
    }),
  ];
}
