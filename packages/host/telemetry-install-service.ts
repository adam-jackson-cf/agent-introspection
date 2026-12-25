import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  renderSharedLaunchdPlist,
  renderSharedSystemdUnit,
} from "../core/service-unit";
import { loadRuntimeAsset } from "./runtime-assets";
import { RELAY_BUNDLE } from "./runtime-constants";
import { resolveRelayConfigPath } from "./telemetry-install-config";
import {
  DEFAULT_GATEWAY_LISTEN,
  DEFAULT_SIGNOZ_UPSTREAM,
  expandHomePath,
  GATEWAY_PLIST_LABEL,
  GATEWAY_REL_PATH,
  isRegularFile,
  RELAY_REL_PATH,
  RELAY_STATE_REL_PATH,
  resolveJsRuntime,
  runCommandSync,
  safeRealpath,
  whichBinary,
  writeManagedFile,
  type CommandRunner,
  type GatewayInstallOptions,
  type Locator,
  type ManagedFileResult,
  type RelayInstallOptions,
  type ServiceUnitSpec,
} from "./telemetry-install-types";

export interface ServiceUnitResult {
  readonly path: string;
  readonly platform: string;
  readonly file: ManagedFileResult;
  readonly state: string;
}

export interface GatewayInstallResult extends ManagedFileResult {
  readonly service?: ServiceUnitResult;
  readonly auth_token_file?: ManagedFileResult;
}

const SERVICE_ACTIVATE_TIMEOUT_MS = 10_000;

function defaultServiceRunner(command: readonly string[]) {
  return runCommandSync(command, SERVICE_ACTIVATE_TIMEOUT_MS);
}

export function renderLaunchdPlist(
  label: string,
  programArgs: readonly string[],
  logDir: string,
  env?: Readonly<Record<string, string>> | null,
): string {
  return renderSharedLaunchdPlist({
    label,
    programArgs,
    logDir,
    ...(env !== undefined ? { env } : {}),
  });
}

export function renderSystemdUnit(
  description: string,
  execStart: readonly string[],
  env?: Readonly<Record<string, string>> | null,
): string {
  return renderSharedSystemdUnit({
    description,
    execStart,
    ...(env !== undefined ? { env } : {}),
  });
}

export function activateServiceUnit(
  plat: string,
  label: string,
  unitName: string,
  servicePath: string,
  runner: CommandRunner = defaultServiceRunner,
): string {
  try {
    if (plat === "darwin") {
      const uid = process.getuid ? process.getuid() : 0;
      runner(["launchctl", "bootout", `gui/${uid}/${label}`]);
      const boot = runner([
        "launchctl",
        "bootstrap",
        `gui/${uid}`,
        servicePath,
      ]);
      return boot.returncode === 0
        ? "active"
        : `activation_failed(${boot.returncode})`;
    }
    runner(["systemctl", "--user", "daemon-reload"]);
    const en = runner(["systemctl", "--user", "enable", `${unitName}.service`]);
    if (en.returncode !== 0) return `activation_failed(${en.returncode})`;
    const restarted = runner([
      "systemctl",
      "--user",
      "restart",
      `${unitName}.service`,
    ]);
    return restarted.returncode === 0
      ? "active"
      : `restart_failed(${restarted.returncode})`;
  } catch {
    return "activation_unavailable";
  }
}

export function installServiceUnit(
  spec: ServiceUnitSpec,
  runner: CommandRunner = defaultServiceRunner,
): ServiceUnitResult {
  const plat = spec.platformName ?? process.platform;
  const dryRun = spec.dryRun ?? false;
  const activate = spec.activate ?? true;
  let servicePath: string;
  let content: string;
  if (plat === "darwin") {
    servicePath = join(
      spec.home,
      "Library",
      "LaunchAgents",
      `${spec.label}.plist`,
    );
    const logDir = join(spec.home, RELAY_STATE_REL_PATH, "logs");
    if (!dryRun) mkdirSync(logDir, { recursive: true });
    content = renderLaunchdPlist(spec.label, spec.programArgs, logDir);
  } else {
    servicePath = join(
      spec.home,
      ".config",
      "systemd",
      "user",
      `${spec.unitName}.service`,
    );
    content = renderSystemdUnit(spec.description, spec.programArgs);
  }
  const fileResult = writeManagedFile(servicePath, content, 0o644, { dryRun });
  let state = dryRun ? "dry_run" : "installed";
  if (!dryRun && activate) {
    state = activateServiceUnit(
      plat,
      spec.label,
      spec.unitName,
      servicePath,
      runner,
    );
  }
  return { path: servicePath, platform: plat, file: fileResult, state };
}

export function installRelayBundle(
  options: RelayInstallOptions,
): ManagedFileResult {
  const target = join(options.home, RELAY_REL_PATH);
  return writeManagedFile(target, loadRuntimeAsset(RELAY_BUNDLE), 0o755, {
    dryRun: options.dryRun,
  });
}

function gatewayEnv(
  opts: GatewayInstallOptions,
): Readonly<Record<string, string | undefined>> {
  if (opts.env != null) return opts.env;
  return safeRealpath(opts.home) === safeRealpath(homedir()) ? process.env : {};
}

function parseGatewayTokens(rawTokens: string): string[] {
  const tokens = rawTokens
    .replaceAll("\n", ",")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (tokens.length === 0) {
    throw new Error(
      "INTROSPECTION_GATEWAY_AUTH_TOKENS did not contain any valid tokens",
    );
  }
  return tokens;
}

function resolveGatewayAuthTokenFile(
  opts: GatewayInstallOptions,
): readonly [string | null, ManagedFileResult | null] {
  if (opts.disableAuth) return [null, null];
  if (opts.authTokenFile != null) return [opts.authTokenFile, null];
  const environ = gatewayEnv(opts);
  const explicitFile = (
    environ["INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE"] ?? ""
  ).trim();
  if (explicitFile) return [expandHomePath(explicitFile), null];
  const tokenPath = join(
    dirname(resolveRelayConfigPath(opts.home, opts.env)),
    "gateway-auth-tokens",
  );
  const rawTokens = (environ["INTROSPECTION_GATEWAY_AUTH_TOKENS"] ?? "").trim();
  if (rawTokens) {
    const fileRes = writeManagedFile(
      tokenPath,
      `${parseGatewayTokens(rawTokens).join("\n")}\n`,
      0o600,
      { dryRun: opts.dryRun },
    );
    return [tokenPath, fileRes];
  }
  if (isRegularFile(tokenPath) && readFileSync(tokenPath, "utf8").trim()) {
    return [tokenPath, { path: tokenPath, action: "keep", backup: null }];
  }
  return [null, null];
}

function buildGatewayServiceSpec(
  opts: GatewayInstallOptions,
  runtime: string,
  target: string,
  tokenFile: string | null,
): ServiceUnitSpec {
  const programArgs = [
    runtime,
    target,
    "--listen",
    opts.listen ?? DEFAULT_GATEWAY_LISTEN,
    "--upstream",
    opts.upstream ?? DEFAULT_SIGNOZ_UPSTREAM,
  ];
  if (tokenFile !== null) programArgs.push("--auth-token-file", tokenFile);
  return {
    home: opts.home,
    label: GATEWAY_PLIST_LABEL,
    unitName: "agent-introspection-gateway",
    description: "Agent Introspection Telemetry Gateway Service",
    programArgs,
    platformName: opts.platformName,
    dryRun: opts.dryRun,
    activate: opts.activateService ?? true,
  };
}

export function installGatewayBundle(
  home: string,
  params?: {
    dryRun?: boolean | undefined;
    options?: GatewayInstallOptions | undefined;
    locate?: Locator | undefined;
    runner?: CommandRunner | undefined;
  },
): GatewayInstallResult {
  const opts: GatewayInstallOptions = params?.options ?? {
    home,
    dryRun: params?.dryRun,
  };
  const target = join(opts.home, GATEWAY_REL_PATH);
  const bundleRes = writeManagedFile(
    target,
    loadRuntimeAsset("gateway.mjs"),
    0o755,
    { dryRun: opts.dryRun },
  );
  if (!opts.installService) return bundleRes;
  const runtime =
    opts.runtimeBinary ?? resolveJsRuntime(params?.locate ?? whichBinary);
  const [tokenFile, tokenRes] = resolveGatewayAuthTokenFile(opts);
  const spec = buildGatewayServiceSpec(opts, runtime, target, tokenFile);
  const service = installServiceUnit(spec, params?.runner);
  return tokenRes !== null
    ? { ...bundleRes, service, auth_token_file: tokenRes }
    : { ...bundleRes, service };
}
