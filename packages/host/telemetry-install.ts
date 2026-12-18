/**
 * Top-level telemetry relay & gateway installer orchestration and public exports.
 * Ported from `src/agent_introspection/host/telemetry_install.py`.
 */

import { join, resolve } from "node:path";
import {
  removeClaudeRelayHooks,
  wireAgyRelayHooks,
  wireClaudeRelayHooks,
} from "./telemetry-install-claude-agy";
import {
  shouldPreserveRelayConfig,
  wireClaudeProxyEndpoint,
  wireCodexProxyEndpoint,
  wireOmpProxyEndpoint,
} from "./telemetry-install-proxy";
import {
  discoverClaudeSettingsPaths,
  discoverCodexConfigPaths,
  resolveRelayConfigPath,
  writeRelayConfig,
} from "./telemetry-install-config";
import {
  requireOmp,
  unlinkOmpExtension,
  wireOmpExtension,
} from "./telemetry-install-omp";
import {
  installRelayBundle,
  installServiceUnit,
  type ServiceUnitResult,
} from "./telemetry-install-service";
import {
  DEFAULT_PROXY_LISTEN,
  DEFAULT_SIGNOZ_UPSTREAM,
  isRegularFile,
  RELAY_PROXY_PLIST_LABEL,
  RELAY_REL_PATH,
  resolveJsRuntime,
  SYSTEM_OMP,
  TelemetryInstallError,
  whichBinary,
  type CommandRunner,
  type HarnessHookOptions,
  type Locator,
  type ManagedFileResult,
  type OmpProgram,
  type RelayInstallOptions,
} from "./telemetry-install-types";

export * from "./telemetry-install-claude-agy";
export * from "./telemetry-install-cli";
export * from "./telemetry-install-config";
export * from "./telemetry-install-omp";
export * from "./telemetry-install-proxy";
export * from "./telemetry-install-service";
export * from "./telemetry-install-types";

type EnvMap = Readonly<Record<string, string | undefined>>;

export interface InstallRelayResult {
  readonly dry_run: boolean;
  readonly runtime: string;
  readonly relay_path: string;
  readonly bundle: ManagedFileResult;
  readonly config: ManagedFileResult;
  readonly harnesses: Record<string, unknown>;
  readonly proxy_service: ServiceUnitResult | null;
}

export interface InstallRelayExtraOptions {
  readonly harnesses?: readonly string[] | undefined;
  readonly locate?: Locator | undefined;
  readonly platformName?: string | null | undefined;
  readonly env?: EnvMap | null | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly runner?: CommandRunner | undefined;
}

function syncHarnessRelayConfig(
  relayOpts: RelayInstallOptions,
  configPath: string,
  explicitMode: string | undefined,
): ManagedFileResult {
  return shouldPreserveRelayConfig(configPath, explicitMode)
    ? { path: configPath, action: "unchanged", backup: null }
    : writeRelayConfig(relayOpts, configPath);
}

/** Install `relay.mjs` + `relay.toml` and wire one harness's hooks/extension. */
export function installHarnessHooks(
  adapter: string,
  settings: readonly string[],
  options: HarnessHookOptions,
): Record<string, unknown> {
  const omp = options.omp ?? SYSTEM_OMP;
  requireOmp(adapter, omp);
  const relayOpts: RelayInstallOptions = {
    home: options.home,
    endpoint: options.endpoint ?? DEFAULT_SIGNOZ_UPSTREAM,
    mode: options.mode ?? "direct_otlp",
    promptExport: options.promptExport ?? false,
    dryRun: options.dryRun ?? false,
    runtimeBinary: options.runtimeBinary,
  };
  const bundleRes = installRelayBundle(relayOpts);
  const configPath = resolveRelayConfigPath(options.home, options.env);
  const configRes = syncHarnessRelayConfig(relayOpts, configPath, options.mode);
  const result: Record<string, unknown> = { runtime: [bundleRes, configRes] };
  if (adapter === "claude-code") {
    if (settings.length === 0) {
      throw new TelemetryInstallError(
        "no Claude Code settings file to hold the hooks",
      );
    }
    const runtime = options.runtimeBinary ?? resolveJsRuntime(omp.locate);
    const relayPath = join(options.home, RELAY_REL_PATH);
    result["settings"] = settings.map((item) =>
      wireClaudeRelayHooks(resolve(item), runtime, relayPath, {
        configPath,
        dryRun: options.dryRun,
        backedUp: options.backedUp,
      }),
    );
  } else if (adapter === "omp") {
    const ompRes = wireOmpExtension(options.home, {
      omp,
      dryRun: options.dryRun,
      activate: true,
    });
    result["runtime"] = [bundleRes, configRes, ...ompRes.files];
    result["plugin"] = ompRes.plugin;
  }
  return result;
}

export function removeHarnessHooks(
  adapter: string,
  settings: readonly string[],
  options: HarnessHookOptions,
): Record<string, unknown> {
  if (adapter === "claude-code" && settings.length > 0) {
    return {
      settings: settings.map((item) =>
        removeClaudeRelayHooks(resolve(item), { dryRun: options.dryRun }),
      ),
    };
  }
  if (adapter === "omp") {
    const plugin = unlinkOmpExtension(options.home, {
      omp: options.omp ?? SYSTEM_OMP,
      dryRun: options.dryRun,
    });
    return { plugin };
  }
  return {};
}

function wireProxyEndpoints(
  options: RelayInstallOptions,
  harnesses: readonly string[],
  configPath: string,
  env: EnvMap | null | undefined,
  harnessResults: Record<string, unknown>,
): void {
  const proxyListen = options.proxyListen ?? DEFAULT_PROXY_LISTEN;
  const codexPaths = discoverCodexConfigPaths(options.home, env);
  const activeCodex = codexPaths.filter(
    (item) => harnesses.includes("codex") || isRegularFile(item),
  );
  if (activeCodex.length > 0) {
    const codexResults = activeCodex.map((item) =>
      wireCodexProxyEndpoint(item, proxyListen, { dryRun: options.dryRun }),
    );
    harnessResults["codex-proxy"] =
      codexResults.length === 1 ? codexResults[0] : codexResults;
  }
  const ompEnv = join(options.home, ".omp", ".env");
  if (
    harnesses.includes("omp") ||
    harnesses.includes("oh-my-pi") ||
    isRegularFile(ompEnv)
  ) {
    harnessResults["omp-proxy"] = wireOmpProxyEndpoint(ompEnv, proxyListen, {
      configPath,
      dryRun: options.dryRun,
    });
  }
}

interface RelayWireContext {
  readonly options: RelayInstallOptions;
  readonly runtime: string;
  readonly relayPath: string;
  readonly configPath: string;
  readonly env: EnvMap | null | undefined;
}

function wireClaudeHarness(
  ctx: RelayWireContext,
  harnessResults: Record<string, unknown>,
): void {
  const { options, runtime, relayPath, configPath, env } = ctx;
  const claudePaths = discoverClaudeSettingsPaths(options.home, env);
  const hookResults = claudePaths.map((item) =>
    wireClaudeRelayHooks(item, runtime, relayPath, {
      configPath,
      dryRun: options.dryRun,
    }),
  );
  harnessResults["claude-code"] =
    hookResults.length === 1 ? hookResults[0] : hookResults;
  if (options.proxyEnabled) {
    const proxyListen = options.proxyListen ?? DEFAULT_PROXY_LISTEN;
    const proxyResults = claudePaths.map((item) =>
      wireClaudeProxyEndpoint(item, proxyListen, { dryRun: options.dryRun }),
    );
    harnessResults["claude-code-proxy"] =
      proxyResults.length === 1 ? proxyResults[0] : proxyResults;
  }
}

function wireSelectedHarnesses(
  ctx: RelayWireContext,
  harnesses: readonly string[],
  omp: OmpProgram,
  harnessResults: Record<string, unknown>,
): void {
  const { options, runtime, relayPath, configPath } = ctx;
  if (harnesses.includes("claude-code")) {
    wireClaudeHarness(ctx, harnessResults);
  }
  if (harnesses.includes("agy") || harnesses.includes("antigravity-cli")) {
    harnessResults["agy"] = wireAgyRelayHooks(
      options.home,
      runtime,
      relayPath,
      { configPath, dryRun: options.dryRun },
    );
  }
  if (harnesses.includes("omp") || harnesses.includes("oh-my-pi")) {
    harnessResults["omp"] = wireOmpExtension(options.home, {
      omp,
      dryRun: options.dryRun,
      activate: options.activateService ?? true,
    });
  }
}

function installProxyService(
  ctx: RelayWireContext,
  extra?: InstallRelayExtraOptions,
): ServiceUnitResult {
  const { options, runtime, relayPath, configPath } = ctx;
  return installServiceUnit(
    {
      home: options.home,
      label: RELAY_PROXY_PLIST_LABEL,
      unitName: "agent-introspection-relay-proxy",
      description: "Agent Introspection Telemetry Relay OTLP Scrubber Proxy",
      programArgs: [runtime, relayPath, "proxy", "--config", configPath],
      platformName: extra?.platformName,
      dryRun: options.dryRun,
      activate: options.activateService ?? true,
    },
    extra?.runner,
  );
}

function resolveRelayInstallContext(
  options: RelayInstallOptions,
  extra?: InstallRelayExtraOptions,
) {
  const harnesses = extra?.harnesses ?? ["claude-code", "agy"];
  const locate = extra?.locate ?? whichBinary;
  const runtime = options.runtimeBinary ?? resolveJsRuntime(locate);
  const relayPath = join(options.home, RELAY_REL_PATH);
  const configPath = resolveRelayConfigPath(options.home, extra?.env);
  const omp: OmpProgram = extra?.omp ?? { locate, run: SYSTEM_OMP.run };
  const ctx: RelayWireContext = {
    options,
    runtime,
    relayPath,
    configPath,
    env: extra?.env,
  };
  return { harnesses, omp, ctx };
}

export function installRelay(
  options: RelayInstallOptions,
  extra?: InstallRelayExtraOptions,
): InstallRelayResult {
  const { harnesses, omp, ctx } = resolveRelayInstallContext(options, extra);
  const bundleRes = installRelayBundle(options);
  const configRes = writeRelayConfig(options, ctx.configPath);
  const harnessResults: Record<string, unknown> = {};
  wireSelectedHarnesses(ctx, harnesses, omp, harnessResults);

  let proxyService: ServiceUnitResult | null = null;
  if (options.proxyEnabled) {
    wireProxyEndpoints(
      options,
      harnesses,
      ctx.configPath,
      ctx.env,
      harnessResults,
    );
    proxyService = installProxyService(ctx, extra);
  }

  return {
    dry_run: options.dryRun ?? false,
    runtime: ctx.runtime,
    relay_path: ctx.relayPath,
    bundle: bundleRes,
    config: configRes,
    harnesses: harnessResults,
    proxy_service: proxyService,
  };
}
