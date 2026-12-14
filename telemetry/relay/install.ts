/**
 * Self-contained Node.js >=18 installer and uninstaller for `relay.mjs`.
 * Eliminates Python, uv, and git from producer/client machines.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  DEFAULT_ENDPOINT,
  DEFAULT_PROXY_LISTEN,
  type RelayDeliveryMode,
} from "../protocol/config";
import {
  writeManagedFile,
  type ManagedFileResult,
} from "../protocol/file-edit";
import {
  installServiceUnit,
  removeServiceUnit,
  stableRuntimePath,
  type ServiceUnitResult,
} from "../protocol/service-unit";
import {
  maybeSaveAuthToken,
  writeRelayToml,
  type RelayConfigWriteOptions,
} from "./relay-config-write";
import {
  ALL_HARNESSES,
  normalizeHarnessKey,
  unwireClaudeCode,
  wireClaudeCode,
  wireCodex,
  type CanonicalHarness,
  type HarnessWireContext,
} from "./wire-claude-codex";
import { unwireAgy, unwireOmp, wireAgy, wireOmp } from "./wire-omp-agy";

export const RELAY_PROXY_PLIST_LABEL = "dev.agent-introspection.relay-proxy";
export const RELAY_PROXY_UNIT_NAME = "agent-introspection-relay-proxy";
export const DEFAULT_GATEWAY_ENDPOINT = "http://127.0.0.1:4320";

export interface RelaySelfInstallOptions extends RelayConfigWriteOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  sourceScriptPath?: string;
  runtime?: string;
  endpoint?: string;
  mode?: RelayDeliveryMode;
  harnesses?: string[];
  configPath?: string;
  installService?: boolean;
  activate?: boolean;
}

function binaryOnPath(name: string, env: NodeJS.ProcessEnv): boolean {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return true;
  }
  return false;
}

function hasHarness(
  bin: string,
  dirParts: string[],
  home: string,
  env: NodeJS.ProcessEnv,
): boolean {
  return binaryOnPath(bin, env) || existsSync(join(home, ...dirParts));
}

export function detectInstalledHarnesses(
  home: string,
  env: NodeJS.ProcessEnv,
): CanonicalHarness[] {
  const found: CanonicalHarness[] = [];
  if (hasHarness("claude", [".claude"], home, env)) found.push("claude-code");
  if (hasHarness("codex", [".codex"], home, env) || env["CODEX_HOME"]?.trim()) {
    found.push("codex");
  }
  if (hasHarness("omp", [".omp"], home, env)) found.push("oh-my-pi");
  if (hasHarness("agy", [".gemini", "antigravity-cli"], home, env)) {
    found.push("antigravity-cli");
  }
  return found.length > 0 ? found : ["claude-code", "codex"];
}

function looksLikeDirectOtlp(endpoint: string): boolean {
  const clean = endpoint.trim().replace(/\/+$/, "").toLowerCase();
  return (
    clean.includes(":4318") ||
    clean.endsWith("/v1/logs") ||
    clean.endsWith("/v1/traces") ||
    clean.endsWith("/v1/metrics")
  );
}

function resolveEndpointAndMode(
  endpointArg?: string,
  modeArg?: RelayDeliveryMode,
): { endpoint: string; mode: RelayDeliveryMode } {
  if (modeArg) {
    const fallback =
      modeArg === "gateway" ? DEFAULT_GATEWAY_ENDPOINT : DEFAULT_ENDPOINT;
    return {
      endpoint: (endpointArg || fallback).replace(/\/+$/, ""),
      mode: modeArg,
    };
  }
  const ep = (endpointArg || DEFAULT_GATEWAY_ENDPOINT).replace(/\/+$/, "");
  return {
    endpoint: ep,
    mode: looksLikeDirectOtlp(ep) ? "direct_otlp" : "gateway",
  };
}

function defaultRelayConfigPath(home: string, env: NodeJS.ProcessEnv): string {
  const explicit = env["AGENT_INTROSPECTION_RELAY_CONFIG"]?.trim();
  if (explicit) return explicit;
  const base = env["XDG_CONFIG_HOME"]?.trim() || join(home, ".config");
  return join(base, "agent-introspection", "relay.toml");
}

function resolveHarnesses(
  raw: string[] | undefined,
  home: string,
  env: NodeJS.ProcessEnv,
): CanonicalHarness[] {
  if (!raw || raw.length === 0) return detectInstalledHarnesses(home, env);
  const out: CanonicalHarness[] = [];
  for (const item of raw) {
    if (item.trim().toLowerCase() === "all") out.push(...ALL_HARNESSES);
    else out.push(normalizeHarnessKey(item));
  }
  return [...new Set(out)];
}

function installBundleCopy(
  sourcePath: string | undefined,
  targetPath: string,
  dryRun: boolean,
): ManagedFileResult {
  if (
    !sourcePath ||
    !sourcePath.endsWith(".mjs") ||
    !existsSync(sourcePath) ||
    resolve(sourcePath) === resolve(targetPath)
  ) {
    return { path: targetPath, action: "unchanged", backup: null };
  }
  return writeManagedFile({
    target: targetPath,
    content: readFileSync(sourcePath, "utf8"),
    mode: 0o755,
    dryRun,
  });
}

function wireSelectedHarnesses(
  harnesses: CanonicalHarness[],
  ctx: HarnessWireContext,
): Record<string, unknown> {
  const results: Record<string, unknown> = {};
  for (const h of harnesses) {
    if (h === "claude-code") results[h] = wireClaudeCode(ctx);
    else if (h === "codex") results[h] = wireCodex(ctx);
    else if (h === "oh-my-pi") results[h] = wireOmp(ctx);
    else results[h] = wireAgy(ctx);
  }
  return results;
}

function maybeInstallProxyService(
  options: RelaySelfInstallOptions,
  paths: {
    home: string;
    runtime: string;
    relayPath: string;
    configPath: string;
  },
): ServiceUnitResult | null {
  if (!options.proxy || options.installService === false) return null;
  return installServiceUnit({
    home: paths.home,
    label: RELAY_PROXY_PLIST_LABEL,
    unitName: RELAY_PROXY_UNIT_NAME,
    description: "Agent Introspection Telemetry Relay OTLP Scrubber Proxy",
    programArgs: [
      paths.runtime,
      paths.relayPath,
      "proxy",
      "--config",
      paths.configPath,
    ],
    logDir: join(
      paths.home,
      ".local",
      "state",
      "agent-introspection",
      "relay",
      "logs",
    ),
    ...(options.platform ? { platform: options.platform } : {}),
    dryRun: Boolean(options.dryRun),
    activate: options.activate !== false,
  });
}

function resolveInstallContext(options: RelaySelfInstallOptions) {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  const runtime = options.runtime ?? stableRuntimePath();
  const relayPath = join(
    home,
    ".local",
    "lib",
    "agent-introspection",
    "relay.mjs",
  );
  const configPath = options.configPath ?? defaultRelayConfigPath(home, env);
  const { endpoint, mode } = resolveEndpointAndMode(
    options.endpoint,
    options.mode,
  );
  const otlpTarget = options.proxy
    ? `http://${options.proxyListen ?? DEFAULT_PROXY_LISTEN}`
    : endpoint;
  return {
    home,
    env,
    dryRun,
    runtime,
    relayPath,
    configPath,
    endpoint,
    mode,
    otlpTarget,
  };
}

export function installRelaySelf(
  options: RelaySelfInstallOptions = {},
): Record<string, unknown> {
  const ctx = resolveInstallContext(options);
  const saved = maybeSaveAuthToken(options, ctx.configPath, ctx.env);
  const bundle = installBundleCopy(
    options.sourceScriptPath,
    ctx.relayPath,
    ctx.dryRun,
  );
  const config = writeRelayToml(options, ctx.configPath, {
    endpoint: ctx.endpoint,
    mode: ctx.mode,
    ...(saved.tokenFile ? { tokenFile: saved.tokenFile } : {}),
  });
  const harnesses = resolveHarnesses(options.harnesses, ctx.home, ctx.env);
  const wired = wireSelectedHarnesses(harnesses, {
    ...ctx,
    promptExport: Boolean(options.promptExport),
    activate: options.activate !== false,
    backedUp: new Set<string>(),
  });
  const proxyService = maybeInstallProxyService(options, ctx);
  return {
    dry_run: ctx.dryRun,
    runtime: ctx.runtime,
    relay_path: ctx.relayPath,
    config_path: ctx.configPath,
    endpoint: ctx.endpoint,
    mode: ctx.mode,
    otlp_target: ctx.otlpTarget,
    harnesses_configured: harnesses,
    bundle,
    config,
    ...(saved.fileResult ? { auth_token_file: saved.fileResult } : {}),
    harnesses: wired,
    proxy_service: proxyService,
  };
}

export function uninstallRelaySelf(
  options: {
    home?: string;
    env?: NodeJS.ProcessEnv;
    platform?: string;
    dryRun?: boolean;
    activate?: boolean;
  } = {},
): Record<string, unknown> {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  return {
    dry_run: dryRun,
    claude_code: unwireClaudeCode(home, env, dryRun),
    oh_my_pi: unwireOmp(home, dryRun),
    antigravity_cli: unwireAgy(home, dryRun),
    proxy_service: removeServiceUnit({
      home,
      label: RELAY_PROXY_PLIST_LABEL,
      unitName: RELAY_PROXY_UNIT_NAME,
      ...(options.platform ? { platform: options.platform } : {}),
      dryRun,
      activate: options.activate !== false,
    }),
  };
}
