/**
 * Shared runtime path constants and AGY OTel readiness diagnostics.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

export const MANAGED_RUNTIME = ".local/lib/agent-introspection";
export const RELAY_BUNDLE = "relay.mjs";
export const OMP_PLUGIN_LINK =
  ".omp/plugins/node_modules/agent-introspection-activity";
export const OMP_PLUGIN_FILES = ["package.json", "activity.ts"] as const;

export const CLAUDE_HOOK_EVENTS: Readonly<Record<string, string | null>> = {
  PreToolUse: "*",
  PostToolUseFailure: "*",
  UserPromptSubmit: null,
  Stop: null,
  StopFailure: null,
  SubagentStart: null,
  PreCompact: null,
};

export const AGY_OTEL_PLUGIN_DIR = ".gemini/config/plugins/agy-otel";
export const AGY_OTEL_SETTINGS = ".gemini/antigravity-cli/settings.json";
export const AGY_OTEL_HOOK_EVENTS = [
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;
export const AGY_OTEL_FIX =
  "run `agent-introspection relay install --harness agy`, then restart Antigravity CLI sessions";

export type RuntimeLocator = (name: string) => string | null;

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Format a path relative to `home` as `~/...`, matching Python `shown_path`. */
export function shownPath(targetPath: string, home: string): string {
  const rel = relative(home, targetPath);
  if (rel === "") return "~/.";
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    const posix = rel.split(sep).join("/");
    return `~/${posix}`;
  }
  return targetPath;
}

function agyHookCommands(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  const commands: string[] = [];
  for (const entry of entries) {
    if (!isPlainRecord(entry)) continue;
    const command = entry["command"];
    if (typeof command === "string") commands.push(command);
    const nested = entry["hooks"];
    if (!Array.isArray(nested)) continue;
    for (const item of nested) {
      if (isPlainRecord(item) && typeof item["command"] === "string") {
        commands.push(item["command"]);
      }
    }
  }
  return commands;
}

function readJsonFile(
  filePath: string,
  home: string,
): { readonly parsed?: unknown; readonly error?: string } {
  if (!isRegularFile(filePath)) {
    return { error: `${shownPath(filePath, home)} does not exist` };
  }
  try {
    return { parsed: JSON.parse(readFileSync(filePath, "utf8")) };
  } catch {
    return { error: `${shownPath(filePath, home)} is not valid JSON` };
  }
}

function agyHooksProblems(hooksPath: string, home: string): string[] {
  const loaded = readJsonFile(hooksPath, home);
  if (loaded.error !== undefined) return [loaded.error];
  const pluginHooks = isPlainRecord(loaded.parsed)
    ? loaded.parsed["agy-otel"]
    : undefined;
  if (!isPlainRecord(pluginHooks)) {
    return [`${shownPath(hooksPath, home)} has no \`agy-otel\` hooks table`];
  }
  const missing: string[] = [];
  for (const event of AGY_OTEL_HOOK_EVENTS) {
    const commands = agyHookCommands(pluginHooks[event]);
    const ok = commands.some(
      (cmd) => cmd.includes(RELAY_BUNDLE) && cmd.includes(`hook agy ${event}`),
    );
    if (!ok) missing.push(event);
  }
  if (missing.length > 0) {
    return [
      `${shownPath(hooksPath, home)} is missing hooks for ${missing.join(", ")}`,
    ];
  }
  return [];
}

function agyStatuslineProblems(settingsPath: string, home: string): string[] {
  const loaded = readJsonFile(settingsPath, home);
  if (loaded.error !== undefined) return [loaded.error];
  const statusline = isPlainRecord(loaded.parsed)
    ? loaded.parsed["statusLine"]
    : undefined;
  let command: unknown;
  if (isPlainRecord(statusline)) {
    command = statusline["command"];
  } else if (typeof statusline === "string") {
    command = statusline;
  }
  const validCmd =
    typeof command === "string" &&
    command.includes(RELAY_BUNDLE) &&
    command.includes("statusline agy");
  if (!validCmd) {
    const shown = shownPath(settingsPath, home);
    return [
      `${shown} statusLine does not run \`${RELAY_BUNDLE} statusline agy\``,
    ];
  }
  return [];
}

/** Validate installed relay bundle, AGY plugin hooks, and statusLine settings. */
export function agyOtelProblems(
  home: string,
  locate?: RuntimeLocator,
): string[] {
  void locate;
  const problems: string[] = [];
  const relayPath = join(home, MANAGED_RUNTIME, RELAY_BUNDLE);
  if (!isRegularFile(relayPath)) {
    problems.push(`${shownPath(relayPath, home)} does not exist`);
  }
  const pluginDir = join(home, AGY_OTEL_PLUGIN_DIR);
  const pluginJson = join(pluginDir, "plugin.json");
  if (!isRegularFile(pluginJson)) {
    problems.push(`${shownPath(pluginJson, home)} does not exist`);
  }
  problems.push(...agyHooksProblems(join(pluginDir, "hooks.json"), home));
  problems.push(...agyStatuslineProblems(join(home, AGY_OTEL_SETTINGS), home));
  return problems;
}
