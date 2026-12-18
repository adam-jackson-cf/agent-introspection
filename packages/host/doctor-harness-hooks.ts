/**
 * Activity hook, OMP plugin, relay runtime, and AGY exporter checks.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import {
  cliCommand,
  resolveStrictFalse,
  shownPath,
} from "./doctor-harness-format";
import {
  check,
  guarded,
  isPlainRecord,
  type Check,
  type HarnessProbes,
  type LoadedFile,
} from "./doctor-harness-types";
import type { Profile } from "./profiles";
import { loadRuntimeAsset } from "./runtime-assets";
import {
  AGY_OTEL_FIX,
  agyOtelProblems,
  CLAUDE_HOOK_EVENTS,
  MANAGED_RUNTIME,
  OMP_PLUGIN_FILES,
  OMP_PLUGIN_LINK,
  RELAY_BUNDLE,
} from "./runtime-constants";

function isRegularFile(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function isSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function isExecutable(targetPath: string): boolean {
  try {
    accessSync(targetPath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isRelayClaudeCommand(command: unknown, event: string): boolean {
  return (
    typeof command === "string" &&
    command.includes(RELAY_BUNDLE) &&
    command.includes(`hook claude-code ${event}`)
  );
}

function entryRunsRelay(
  entry: unknown,
  matcher: string | null,
  event: string,
): boolean {
  if (!isPlainRecord(entry)) return false;
  if (matcher !== null && entry["matcher"] !== matcher) return false;
  const hooks = entry["hooks"];
  return (
    Array.isArray(hooks) &&
    hooks.some(
      (hook) =>
        isPlainRecord(hook) && isRelayClaudeCommand(hook["command"], event),
    )
  );
}

function runsRelay(
  entries: unknown,
  matcher: string | null,
  event: string,
): boolean {
  return (
    Array.isArray(entries) &&
    entries.some((entry) => entryRunsRelay(entry, matcher, event))
  );
}

export function claudeHooksCheck(
  files: readonly LoadedFile[],
  home: string,
  configPath?: string | null,
): Check {
  void home;
  const fix = `\`${cliCommand("harness configure claude-code", configPath)}\` (with --dry-run first)`;
  const settings = files.find(
    (item) => item.spec.format === "json" && !item.error,
  );
  if (settings === undefined) {
    return check(
      "activity_hooks",
      "fail",
      "no readable settings.json to hold the hooks",
      fix,
    );
  }
  const rawHooks = settings.document["hooks"];
  const table = isPlainRecord(rawHooks) ? rawHooks : {};
  const entries = Object.entries(CLAUDE_HOOK_EVENTS);
  const missing = entries
    .filter(([event, matcher]) => !runsRelay(table[event], matcher, event))
    .map(([event]) => event);
  if (missing.length > 0) {
    return check(
      "activity_hooks",
      "fail",
      `${missing.length} of ${entries.length} events do not run the managed relay: ${missing.join(", ")}`,
      fix,
    );
  }
  return check(
    "activity_hooks",
    "pass",
    `all ${entries.length} events run the managed relay`,
  );
}

export function ompPluginCheck(
  home: string,
  configPath?: string | null,
): Check {
  const managed = join(home, MANAGED_RUNTIME, "omp");
  const cmd = cliCommand("harness configure omp", configPath);
  const fix = `\`${cmd}\` (with --dry-run first)`;
  const link = join(home, OMP_PLUGIN_LINK);
  if (!existsSync(link)) {
    const problem = isSymlink(link) ? "is a broken link" : "does not exist";
    return check(
      "activity_hooks",
      "fail",
      `${shownPath(link, home)} ${problem}`,
      fix,
    );
  }
  if (resolveStrictFalse(link) !== resolveStrictFalse(managed)) {
    return check(
      "activity_hooks",
      "fail",
      `${shownPath(link, home)} does not resolve to ${shownPath(managed, home)}`,
      fix,
    );
  }
  const absent = OMP_PLUGIN_FILES.filter(
    (name) => !isRegularFile(join(managed, name)),
  );
  if (absent.length > 0) {
    return check(
      "activity_hooks",
      "fail",
      `the plugin lacks ${absent.join(", ")}`,
      fix,
    );
  }
  const stale = OMP_PLUGIN_FILES.filter(
    (name) =>
      readFileSync(join(managed, name), "utf8") !==
      loadRuntimeAsset(`omp/${name}`),
  );
  if (stale.length > 0) {
    return check(
      "activity_hooks",
      "warn",
      `the plugin is out of date: ${stale.join(", ")} differ from what this CLI ships`,
      `\`${cmd}\` updates it`,
    );
  }
  return check(
    "activity_hooks",
    "pass",
    `the omp plugin links ${shownPath(managed, home)}`,
  );
}

export function relayCheck(
  home: string,
  profileKey: string,
  configPath?: string | null,
): Check {
  const relayBundle = join(home, MANAGED_RUNTIME, RELAY_BUNDLE);
  const cmd = cliCommand(`harness configure ${profileKey}`, configPath);
  const fix = `\`${cmd}\` installs it`;
  if (!isRegularFile(relayBundle)) {
    return check(
      "relay_runtime",
      "fail",
      `${shownPath(relayBundle, home)} does not exist`,
      fix,
    );
  }
  if (!isExecutable(relayBundle)) {
    return check(
      "relay_runtime",
      "fail",
      `${shownPath(relayBundle, home)} is not executable`,
      fix,
    );
  }
  const shipped = loadRuntimeAsset(RELAY_BUNDLE);
  if (readFileSync(relayBundle, "utf8") !== shipped) {
    return check(
      "relay_runtime",
      "warn",
      `${shownPath(relayBundle, home)} differs from the relay this CLI ships`,
      `\`${cmd}\` updates it`,
    );
  }
  return check(
    "relay_runtime",
    "pass",
    `${shownPath(relayBundle, home)} is executable and current`,
  );
}

export function exporterChecks(
  profile: Profile,
  probes: HarnessProbes,
): Check[] {
  if (profile.exporter !== "agy-otel") return [];
  const problems = agyOtelProblems(probes.home, probes.which);
  if (problems.length > 0) {
    return [check("exporter", "fail", problems.join("; "), AGY_OTEL_FIX)];
  }
  return [
    check(
      "exporter",
      "pass",
      "relay bundle, AGY plugin hooks, and statusLine are installed",
    ),
  ];
}

export function hookChecks(
  profile: Profile,
  files: readonly LoadedFile[],
  home: string,
  configPath?: string | null,
): Check[] {
  let hookCheck: (() => Check) | null = null;
  if (profile.hookAdapter === "claude-code") {
    hookCheck = () => claudeHooksCheck(files, home, configPath);
  } else if (profile.hookAdapter === "omp") {
    hookCheck = () => ompPluginCheck(home, configPath);
  }
  if (hookCheck === null) return [];
  return [
    ...guarded("activity_hooks", hookCheck),
    ...guarded("relay_runtime", () =>
      relayCheck(home, profile.key, configPath),
    ),
  ];
}
