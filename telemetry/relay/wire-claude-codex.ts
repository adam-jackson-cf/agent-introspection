/**
 * Claude Code and Codex configuration & hook wiring for `relay.mjs install`.
 */

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  NEW_FILE_MODE,
  parseJsonObject,
  renderJsonLike,
  writeManagedFile,
  type ManagedFileResult,
} from "../protocol/file-edit";
import { updateTomlSection } from "../protocol/toml-edit";

export type CanonicalHarness =
  | "claude-code"
  | "codex"
  | "oh-my-pi"
  | "antigravity-cli";

export const ALL_HARNESSES: readonly CanonicalHarness[] = [
  "claude-code",
  "codex",
  "oh-my-pi",
  "antigravity-cli",
];

export const HOOK_TIMEOUT_SECONDS = 10;

const CLAUDE_HOOK_EVENTS: ReadonlyArray<[string, string | null]> = [
  ["PreToolUse", "*"],
  ["PostToolUseFailure", "*"],
  ["UserPromptSubmit", null],
  ["Stop", null],
  ["StopFailure", null],
  ["SubagentStart", null],
  ["PreCompact", null],
];

export interface HarnessWireContext {
  home: string;
  env: NodeJS.ProcessEnv;
  runtime: string;
  relayPath: string;
  configPath: string;
  otlpTarget: string;
  promptExport: boolean;
  dryRun: boolean;
  activate: boolean;
  backedUp: Set<string>;
}

export function normalizeHarnessKey(raw: string): CanonicalHarness {
  const key = raw.trim().toLowerCase();
  if (key === "claude-code" || key === "claude") return "claude-code";
  if (key === "codex") return "codex";
  if (key === "oh-my-pi" || key === "omp") return "oh-my-pi";
  if (key === "antigravity-cli" || key === "agy") return "antigravity-cli";
  throw new Error(
    `unknown harness "${raw}" (expected claude-code, codex, oh-my-pi/omp, or antigravity-cli/agy)`,
  );
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function expandHome(raw: string, home: string): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/")) return join(home, raw.slice(2));
  return raw;
}

export function relayCommand(
  ctx: HarnessWireContext,
  args: string[],
  includeConfig = true,
): string {
  const parts = [ctx.runtime, ctx.relayPath, ...args];
  if (includeConfig && ctx.configPath) {
    parts.push("--config", ctx.configPath);
  }
  return parts.map(shellQuote).join(" ");
}

export function statMode(path: string): number {
  try {
    return lstatSync(path).mode & 0o777;
  } catch {
    return NEW_FILE_MODE;
  }
}

function isManagedClaudeEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object") return false;
  const hooks = (entry as Record<string, unknown>)["hooks"];
  if (!Array.isArray(hooks) || hooks.length === 0) return false;
  return hooks.every((item) => {
    if (!item || typeof item !== "object") return false;
    const cmd = (item as Record<string, unknown>)["command"];
    return (
      typeof cmd === "string" &&
      (cmd.includes("relay.mjs") || cmd.includes("edge.mjs")) &&
      cmd.includes(" hook claude-code ")
    );
  });
}

export function discoverClaudeSettingsPaths(
  home: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const paths: string[] = [];
  const override = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (override) {
    paths.push(join(expandHome(override, home), "settings.json"));
  }
  paths.push(join(home, ".claude", "settings.json"));
  return [...new Set(paths.map((p) => resolve(p)))];
}

export function discoverCodexConfigPaths(
  home: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const paths: string[] = [];
  const codexHome = env["CODEX_HOME"]?.trim();
  if (codexHome) {
    paths.push(join(expandHome(codexHome, home), "config.toml"));
  }
  const defaultCfg = join(home, ".codex", "config.toml");
  if (existsSync(defaultCfg) || !codexHome) {
    paths.push(defaultCfg);
  }
  const orcaRoot = join(
    home,
    "Library",
    "Application Support",
    "orca",
    "codex-accounts",
  );
  if (existsSync(orcaRoot)) {
    try {
      for (const entry of readdirSync(orcaRoot).toSorted()) {
        const cfg = join(orcaRoot, entry, "home", "config.toml");
        if (existsSync(cfg)) paths.push(cfg);
      }
    } catch {
      // ignore unreadable orca directory
    }
  }
  return [...new Set(paths.map((p) => resolve(p)))];
}

function applyClaudeSignalOverrides(
  envObj: Record<string, unknown>,
  base: string,
): void {
  for (const [k, suffix] of [
    ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "/v1/logs"],
    ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "/v1/traces"],
    ["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "/v1/metrics"],
  ] as const) {
    if (k in envObj) envObj[k] = `${base}${suffix}`;
  }
  for (const pk of [
    "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
    "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
    "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
  ]) {
    if (pk in envObj) envObj[pk] = "http/protobuf";
  }
}

function applyClaudeEnv(
  settings: Record<string, unknown>,
  ctx: HarnessWireContext,
): void {
  const current = settings["env"];
  if (
    current !== undefined &&
    (typeof current !== "object" || current === null || Array.isArray(current))
  ) {
    throw new Error("settings.env must be a JSON object");
  }
  const envObj: Record<string, unknown> = {
    ...(current as Record<string, unknown> | undefined),
  };
  const base = ctx.otlpTarget.replace(/\/+$/, "");
  envObj["CLAUDE_CODE_ENABLE_TELEMETRY"] = "1";
  envObj["CLAUDE_CODE_ENHANCED_TELEMETRY_BETA"] = "1";
  envObj["OTEL_METRICS_EXPORTER"] = "otlp";
  envObj["OTEL_LOGS_EXPORTER"] = "otlp";
  envObj["OTEL_TRACES_EXPORTER"] = "otlp";
  envObj["OTEL_EXPORTER_OTLP_ENDPOINT"] = base;
  envObj["OTEL_EXPORTER_OTLP_PROTOCOL"] = "http/protobuf";
  envObj["OTEL_SERVICE_NAME"] = "claude-code";
  applyClaudeSignalOverrides(envObj, base);
  if (ctx.promptExport) {
    envObj["OTEL_LOG_USER_PROMPTS"] = "1";
    envObj["OTEL_LOG_ASSISTANT_RESPONSES"] = "0";
  }
  settings["env"] = envObj;
}

function stripClaudeManagedHooks(
  settings: Record<string, unknown>,
): Record<string, unknown[]> {
  const raw = settings["hooks"] ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("settings.hooks must be a JSON object");
  }
  const hooks = { ...(raw as Record<string, unknown>) };
  const cleaned: Record<string, unknown[]> = {};
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) {
      throw new Error(`settings.hooks.${event} must be an array`);
    }
    const kept = entries.filter((item) => !isManagedClaudeEntry(item));
    if (kept.length > 0) cleaned[event] = kept;
  }
  settings["hooks"] = cleaned;
  return cleaned;
}

export function wireClaudeCode(ctx: HarnessWireContext): ManagedFileResult[] {
  const results: ManagedFileResult[] = [];
  for (const settingsPath of discoverClaudeSettingsPaths(ctx.home, ctx.env)) {
    const before = existsSync(settingsPath)
      ? readFileSync(settingsPath, "utf8")
      : null;
    const doc = parseJsonObject(before, settingsPath);
    applyClaudeEnv(doc, ctx);
    const hooks = stripClaudeManagedHooks(doc);
    for (const [event, matcher] of CLAUDE_HOOK_EVENTS) {
      const cmdEntry = {
        type: "command",
        command: relayCommand(ctx, ["hook", "claude-code", event]),
        timeout: HOOK_TIMEOUT_SECONDS,
      };
      const entry =
        matcher !== null
          ? { matcher, hooks: [cmdEntry] }
          : { hooks: [cmdEntry] };
      hooks[event] = [...(hooks[event] ?? []), entry];
    }
    const mode = before !== null ? statMode(settingsPath) : NEW_FILE_MODE;
    results.push(
      writeManagedFile({
        target: settingsPath,
        content: renderJsonLike(doc, before),
        mode,
        dryRun: ctx.dryRun,
        backedUp: ctx.backedUp,
      }),
    );
  }
  return results;
}

export function unwireClaudeCode(
  home: string,
  env: NodeJS.ProcessEnv,
  dryRun: boolean,
): ManagedFileResult[] {
  const results: ManagedFileResult[] = [];
  for (const settingsPath of discoverClaudeSettingsPaths(home, env)) {
    if (!existsSync(settingsPath)) continue;
    const before = readFileSync(settingsPath, "utf8");
    const doc = parseJsonObject(before, settingsPath);
    const cleaned = stripClaudeManagedHooks(doc);
    if (Object.keys(cleaned).length === 0) delete doc["hooks"];
    results.push(
      writeManagedFile({
        target: settingsPath,
        content: renderJsonLike(doc, before),
        mode: statMode(settingsPath),
        dryRun,
      }),
    );
  }
  return results;
}

export function wireCodex(ctx: HarnessWireContext): ManagedFileResult[] {
  const base = ctx.otlpTarget.replace(/\/+$/, "");
  const updates: Record<string, unknown> = {
    exporter: {
      "otlp-http": { endpoint: `${base}/v1/logs`, protocol: "binary" },
    },
    trace_exporter: {
      "otlp-http": { endpoint: `${base}/v1/traces`, protocol: "binary" },
    },
    metrics_exporter: {
      "otlp-http": { endpoint: `${base}/v1/metrics`, protocol: "binary" },
    },
  };
  if (ctx.promptExport) updates["log_user_prompt"] = true;
  return discoverCodexConfigPaths(ctx.home, ctx.env).map((cfgPath) => {
    const before = existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : "";
    const after = updateTomlSection(before, "otel", updates);
    const mode = existsSync(cfgPath) ? statMode(cfgPath) : NEW_FILE_MODE;
    return writeManagedFile({
      target: cfgPath,
      content: after,
      mode,
      dryRun: ctx.dryRun,
      backedUp: ctx.backedUp,
    });
  });
}
