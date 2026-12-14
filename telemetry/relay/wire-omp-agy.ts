/**
 * Oh-My-Pi (OMP) and Antigravity CLI (AGY) configuration & hook wiring
 * for `relay.mjs install`.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  NEW_FILE_MODE,
  parseJsonObject,
  renderJsonLike,
  updateDotenv,
  writeManagedFile,
  type ManagedFileResult,
} from "../protocol/file-edit";
import { updateTomlSection } from "../protocol/toml-edit";
import { OMP_ACTIVITY_TS, OMP_PACKAGE_JSON } from "./extension-assets";
import {
  HOOK_TIMEOUT_SECONDS,
  relayCommand,
  type HarnessWireContext,
} from "./wire-claude-codex";

const AGY_HOOK_EVENTS = [
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function tryOmpCliLink(
  home: string,
  managedDir: string,
  activate: boolean,
): boolean {
  if (!activate || resolve(home) !== resolve(homedir())) return false;
  try {
    execFileSync("omp", ["plugin", "link", managedDir], {
      stdio: "ignore",
      timeout: 30_000,
    });
    return true;
  } catch {
    return false;
  }
}

function linkOmpDir(
  home: string,
  managedDir: string,
  dryRun: boolean,
  activate: boolean,
): { plugin: string; action: "unchanged" | "link" } {
  const linkPath = join(
    home,
    ".omp",
    "plugins",
    "node_modules",
    "agent-introspection-activity",
  );
  const alreadyLinked =
    existsSync(linkPath) &&
    existsSync(managedDir) &&
    safeRealpath(linkPath) === safeRealpath(managedDir);
  if (alreadyLinked) {
    return { plugin: "agent-introspection-activity", action: "unchanged" };
  }
  if (!dryRun && !tryOmpCliLink(home, managedDir, activate)) {
    mkdirSync(dirname(linkPath), { recursive: true });
    if (isSymlink(linkPath)) unlinkSync(linkPath);
    if (!existsSync(linkPath)) symlinkSync(managedDir, linkPath);
  }
  return { plugin: "agent-introspection-activity", action: "link" };
}

export function wireOmp(ctx: HarnessWireContext): {
  files: ManagedFileResult[];
  plugin: { plugin: string; action: string };
  env: ManagedFileResult;
} {
  const managedDir = join(
    ctx.home,
    ".local",
    "lib",
    "agent-introspection",
    "omp",
  );
  const files = [
    writeManagedFile({
      target: join(managedDir, "activity.ts"),
      content: OMP_ACTIVITY_TS,
      mode: 0o644,
      dryRun: ctx.dryRun,
    }),
    writeManagedFile({
      target: join(managedDir, "package.json"),
      content: OMP_PACKAGE_JSON,
      mode: 0o644,
      dryRun: ctx.dryRun,
    }),
  ];
  const plugin = linkOmpDir(ctx.home, managedDir, ctx.dryRun, ctx.activate);
  const ompEnvPath = join(ctx.home, ".omp", ".env");
  const before = existsSync(ompEnvPath) ? readFileSync(ompEnvPath, "utf8") : "";
  const base = ctx.otlpTarget.replace(/\/+$/, "");
  const envUpdates: Record<string, string> = {
    OTEL_EXPORTER_OTLP_ENDPOINT: base,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
    OTEL_SERVICE_NAME: "oh-my-pi",
  };
  if (ctx.configPath) {
    envUpdates["AGENT_INTROSPECTION_RELAY_CONFIG"] = ctx.configPath;
  }
  if (ctx.promptExport) {
    envUpdates["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] = "1";
  }
  for (const [k, suffix] of [
    ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "/v1/logs"],
    ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "/v1/traces"],
    ["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "/v1/metrics"],
  ] as const) {
    if (before.includes(`${k}=`)) envUpdates[k] = `${base}${suffix}`;
  }
  const envRes = writeManagedFile({
    target: ompEnvPath,
    content: updateDotenv(before, envUpdates),
    mode: NEW_FILE_MODE,
    dryRun: ctx.dryRun,
    backedUp: ctx.backedUp,
  });
  return { files, plugin, env: envRes };
}

export function unwireOmp(
  home: string,
  dryRun: boolean,
): { plugin: string; action: "remove" | "unchanged" } {
  const linkPath = join(
    home,
    ".omp",
    "plugins",
    "node_modules",
    "agent-introspection-activity",
  );
  if (!isSymlink(linkPath) && !existsSync(linkPath)) {
    return { plugin: "agent-introspection-activity", action: "unchanged" };
  }
  if (!dryRun && isSymlink(linkPath)) {
    unlinkSync(linkPath);
  }
  return { plugin: "agent-introspection-activity", action: "remove" };
}

export function wireAgy(ctx: HarnessWireContext): ManagedFileResult[] {
  const pluginDir = join(ctx.home, ".gemini", "config", "plugins", "agy-otel");
  const cmdFor = (event: string) => ({
    type: "command",
    command: relayCommand(ctx, ["hook", "agy", event]),
    timeout: HOOK_TIMEOUT_SECONDS,
  });
  const agyEvents: Record<string, unknown> = {};
  for (const event of AGY_HOOK_EVENTS) {
    agyEvents[event] =
      event === "PreToolUse" || event === "PostToolUse"
        ? [{ matcher: "*", hooks: [cmdFor(event)] }]
        : [cmdFor(event)];
  }
  const settingsPath = join(
    ctx.home,
    ".gemini",
    "antigravity-cli",
    "settings.json",
  );
  const beforeSettings = existsSync(settingsPath)
    ? readFileSync(settingsPath, "utf8")
    : null;
  const settingsDoc = parseJsonObject(beforeSettings, settingsPath);
  settingsDoc["statusLine"] = {
    type: "command",
    command: relayCommand(ctx, ["statusline", "agy"]),
    stack_with_default: true,
  };
  const agyCfgPath = join(ctx.home, ".config", "agy-otel", "config.toml");
  const beforeCfg = existsSync(agyCfgPath)
    ? readFileSync(agyCfgPath, "utf8")
    : "";
  let afterCfg = updateTomlSection(beforeCfg, "otlp", {
    endpoint: ctx.otlpTarget.replace(/\/+$/, ""),
    service_name: "antigravity-cli",
  });
  if (ctx.promptExport) {
    afterCfg = updateTomlSection(afterCfg, "privacy", { export_prompts: true });
  }
  return [
    writeManagedFile({
      target: join(pluginDir, "plugin.json"),
      content: `${JSON.stringify({ name: "agy-otel" }, null, 2)}\n`,
      mode: 0o644,
      dryRun: ctx.dryRun,
    }),
    writeManagedFile({
      target: join(pluginDir, "hooks.json"),
      content: `${JSON.stringify({ "agy-otel": agyEvents }, null, 2)}\n`,
      mode: 0o644,
      dryRun: ctx.dryRun,
    }),
    writeManagedFile({
      target: settingsPath,
      content: renderJsonLike(settingsDoc, beforeSettings),
      mode: NEW_FILE_MODE,
      dryRun: ctx.dryRun,
      backedUp: ctx.backedUp,
    }),
    writeManagedFile({
      target: agyCfgPath,
      content: afterCfg,
      mode: NEW_FILE_MODE,
      dryRun: ctx.dryRun,
      backedUp: ctx.backedUp,
    }),
  ];
}

export function unwireAgy(
  home: string,
  dryRun: boolean,
): { plugin_dir: string; action: "remove" | "unchanged" } {
  const pluginDir = join(home, ".gemini", "config", "plugins", "agy-otel");
  if (!existsSync(pluginDir)) {
    return { plugin_dir: pluginDir, action: "unchanged" };
  }
  if (!dryRun) {
    rmSync(pluginDir, { recursive: true, force: true });
  }
  return { plugin_dir: pluginDir, action: "remove" };
}
