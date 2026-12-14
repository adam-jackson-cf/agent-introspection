/**
 * Self-contained Node.js >=18 installer/uninstaller for `gateway.mjs`.
 * Lets central gateway VMs deploy without Python, uv, or git.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  NEW_FILE_MODE,
  writeManagedFile,
  type ManagedFileResult,
} from "../protocol/file-edit";
import {
  installServiceUnit,
  removeServiceUnit,
  stableRuntimePath,
  type ServiceUnitResult,
} from "../protocol/service-unit";

export const GATEWAY_PLIST_LABEL = "dev.agent-introspection.gateway";
export const GATEWAY_UNIT_NAME = "agent-introspection-gateway";
export const DEFAULT_GATEWAY_LISTEN = "127.0.0.1:4320";
export const DEFAULT_GATEWAY_UPSTREAM = "http://127.0.0.1:4318";

export interface GatewaySelfInstallOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  sourceScriptPath?: string;
  runtime?: string;
  listen?: string;
  upstream?: string;
  authTokenFile?: string;
  disableAuth?: boolean;
  installService?: boolean;
  activate?: boolean;
  dryRun?: boolean;
}

function writeManagedTokens(
  managedPath: string,
  rawTokens: string,
  dryRun: boolean,
): { tokenFile: string; tokenRes: ManagedFileResult } {
  const tokens = rawTokens
    .split(/[\r\n,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    throw new Error(
      "INTROSPECTION_GATEWAY_AUTH_TOKENS did not contain any valid tokens",
    );
  }
  const tokenRes = writeManagedFile({
    target: managedPath,
    content: `${tokens.join("\n")}\n`,
    mode: NEW_FILE_MODE,
    dryRun,
  });
  return { tokenFile: managedPath, tokenRes };
}

function existingTokenFile(path: string): { tokenFile?: string } {
  return existsSync(path) && readFileSync(path, "utf8").trim()
    ? { tokenFile: path }
    : {};
}

function resolveGatewayTokens(
  options: GatewaySelfInstallOptions,
  home: string,
  env: NodeJS.ProcessEnv,
): { tokenFile?: string; tokenRes?: ManagedFileResult } {
  if (options.disableAuth) return {};
  if (options.authTokenFile) return { tokenFile: options.authTokenFile };
  const explicit = env["INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE"]?.trim();
  if (explicit) return { tokenFile: explicit };
  const base = env["XDG_CONFIG_HOME"]?.trim() || join(home, ".config");
  const managedPath = join(base, "agent-introspection", "gateway-auth-tokens");
  const rawTokens = env["INTROSPECTION_GATEWAY_AUTH_TOKENS"]?.trim() ?? "";
  if (rawTokens) {
    return writeManagedTokens(managedPath, rawTokens, Boolean(options.dryRun));
  }
  return existingTokenFile(managedPath);
}

function copyGatewayBundle(
  src: string | undefined,
  gatewayPath: string,
  dryRun: boolean,
): ManagedFileResult {
  if (
    !src ||
    !src.endsWith(".mjs") ||
    !existsSync(src) ||
    resolve(src) === resolve(gatewayPath)
  ) {
    return { path: gatewayPath, action: "unchanged", backup: null };
  }
  return writeManagedFile({
    target: gatewayPath,
    content: readFileSync(src, "utf8"),
    mode: 0o755,
    dryRun,
  });
}

function maybeInstallGatewayService(
  options: GatewaySelfInstallOptions,
  cfg: {
    home: string;
    runtime: string;
    gatewayPath: string;
    listen: string;
    upstream: string;
    tokenFile?: string;
  },
): ServiceUnitResult | null {
  if (!options.installService) return null;
  const programArgs = [
    cfg.runtime,
    cfg.gatewayPath,
    "--listen",
    cfg.listen,
    "--upstream",
    cfg.upstream,
  ];
  if (cfg.tokenFile) programArgs.push("--auth-token-file", cfg.tokenFile);
  return installServiceUnit({
    home: cfg.home,
    label: GATEWAY_PLIST_LABEL,
    unitName: GATEWAY_UNIT_NAME,
    description: "Agent Introspection Telemetry Gateway Service",
    programArgs,
    logDir: join(
      cfg.home,
      ".local",
      "state",
      "agent-introspection",
      "relay",
      "logs",
    ),
    ...(options.platform ? { platform: options.platform } : {}),
    dryRun: options.dryRun ?? false,
    activate: options.activate ?? true,
  });
}

function resolveGatewayDefaults(options: GatewaySelfInstallOptions) {
  const home = options.home ?? homedir();
  return {
    home,
    env: options.env ?? process.env,
    dryRun: Boolean(options.dryRun),
    runtime: options.runtime ?? stableRuntimePath(),
    gatewayPath: join(
      home,
      ".local",
      "lib",
      "agent-introspection",
      "gateway.mjs",
    ),
    listen: options.listen ?? DEFAULT_GATEWAY_LISTEN,
    upstream: options.upstream ?? DEFAULT_GATEWAY_UPSTREAM,
  };
}

export function installGatewaySelf(
  options: GatewaySelfInstallOptions = {},
): Record<string, unknown> {
  const cfg = resolveGatewayDefaults(options);
  const bundle = copyGatewayBundle(
    options.sourceScriptPath,
    cfg.gatewayPath,
    cfg.dryRun,
  );
  const { tokenFile, tokenRes } = resolveGatewayTokens(
    options,
    cfg.home,
    cfg.env,
  );
  const service = maybeInstallGatewayService(options, {
    ...cfg,
    ...(tokenFile ? { tokenFile } : {}),
  });
  return {
    dry_run: cfg.dryRun,
    runtime: cfg.runtime,
    gateway_path: cfg.gatewayPath,
    listen: cfg.listen,
    upstream: cfg.upstream,
    bundle,
    ...(tokenRes ? { auth_token_file: tokenRes } : {}),
    ...(tokenFile ? { auth_token_path: tokenFile } : {}),
    service,
  };
}

export function uninstallGatewaySelf(
  options: {
    home?: string;
    platform?: string;
    dryRun?: boolean;
    activate?: boolean;
  } = {},
): Record<string, unknown> {
  const home = options.home ?? homedir();
  return {
    dry_run: options.dryRun ?? false,
    service: removeServiceUnit({
      home,
      label: GATEWAY_PLIST_LABEL,
      unitName: GATEWAY_UNIT_NAME,
      ...(options.platform ? { platform: options.platform } : {}),
      dryRun: options.dryRun ?? false,
      activate: options.activate ?? true,
    }),
  };
}

const GW_VAL_FLAGS: Record<
  string,
  (opts: GatewaySelfInstallOptions, val: string) => void
> = {
  "--listen": (o, v) => {
    o.listen = v;
  },
  "--upstream": (o, v) => {
    o.upstream = v;
  },
  "--auth-token-file": (o, v) => {
    o.authTokenFile = v;
  },
  "--runtime": (o, v) => {
    o.runtime = v;
  },
};

const GW_BOOL_FLAGS: Record<string, (opts: GatewaySelfInstallOptions) => void> =
  {
    "--service": (o) => {
      o.installService = true;
    },
    "--no-activate": (o) => {
      o.activate = false;
    },
    "--disable-auth": (o) => {
      o.disableAuth = true;
    },
    "--dry-run": (o) => {
      o.dryRun = true;
    },
  };

export function parseGatewayInstallArgs(
  argv: string[],
  sourceScriptPath?: string,
): GatewaySelfInstallOptions {
  const opts: GatewaySelfInstallOptions = sourceScriptPath
    ? { sourceScriptPath }
    : {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const valFn = GW_VAL_FLAGS[arg];
    const next = argv[i + 1];
    if (valFn && next) {
      valFn(opts, next);
      i += 1;
    } else {
      GW_BOOL_FLAGS[arg]?.(opts);
    }
  }
  return opts;
}
