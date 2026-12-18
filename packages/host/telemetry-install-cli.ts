/**
 * Relay CLI (`doctor`, `flush`, `status`) and foreground `gateway serve` runners.
 * Ported from `src/agent_introspection/cli/telemetry.py`.
 */

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { relaySpoolSummary } from "./telemetry-install-config";
import { installGatewayBundle } from "./telemetry-install-service";
import {
  DEFAULT_GATEWAY_LISTEN,
  DEFAULT_SIGNOZ_UPSTREAM,
  GATEWAY_REL_PATH,
  isRegularFile,
  RELAY_REL_PATH,
  resolveJsRuntime,
  runCommandSync,
  whichBinary,
  type CommandRunner,
  type Locator,
  type RelaySpoolSummary,
} from "./telemetry-install-types";

export interface GatewayServeOptions {
  readonly listen?: string | undefined;
  readonly upstream?: string | undefined;
  readonly noPromptExport?: boolean | undefined;
  readonly noCanonicalV1?: boolean | undefined;
  readonly configPath?: string | null | undefined;
  readonly locate?: Locator | undefined;
  readonly runner?: CommandRunner | undefined;
}

export interface GatewayServeResult {
  readonly returncode: number;
  readonly config_path: string;
}

const RELAY_CLI_TIMEOUT_MS = 30_000;

function defaultRelayCliRunner(command: readonly string[]) {
  return runCommandSync(command, RELAY_CLI_TIMEOUT_MS);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRelayJsonOutput(
  output: string,
  returncode: number,
): Record<string, unknown> | null {
  if (!output) return null;
  try {
    const parsed: unknown = JSON.parse(output);
    if (!isPlainRecord(parsed)) return null;
    if (returncode !== 0 && !Object.hasOwn(parsed, "passed")) {
      parsed["passed"] = false;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function runRelayCli(
  home: string,
  argv: readonly string[],
  options?: {
    locate?: Locator | undefined;
    runner?: CommandRunner | undefined;
  },
): Record<string, unknown> {
  const runtime = resolveJsRuntime(options?.locate ?? whichBinary);
  const relayPath = join(home, RELAY_REL_PATH);
  if (!isRegularFile(relayPath)) {
    throw new Error(
      `${relayPath} is not installed; run \`agent-introspection relay install\` first`,
    );
  }
  const runner = options?.runner ?? defaultRelayCliRunner;
  const completed = runner([runtime, relayPath, ...argv]);
  const output = completed.stdout.trim();
  const parsed = parseRelayJsonOutput(output, completed.returncode);
  if (parsed !== null) return parsed;
  return {
    passed: completed.returncode === 0,
    returncode: completed.returncode,
    stdout: output,
    stderr: completed.stderr.trim(),
  };
}

export function relayDoctor(
  home: string,
  options?: {
    offline?: boolean | undefined;
    locate?: Locator | undefined;
    runner?: CommandRunner | undefined;
  },
): Record<string, unknown> {
  const args = options?.offline ? ["doctor", "--offline"] : ["doctor"];
  return runRelayCli(home, args, options);
}

export function relayFlush(
  home: string,
  options?: {
    heartbeat?: boolean | undefined;
    locate?: Locator | undefined;
    runner?: CommandRunner | undefined;
  },
): Record<string, unknown> {
  const args = options?.heartbeat ? ["flush", "--heartbeat"] : ["flush"];
  return runRelayCli(home, args, options);
}

export function relayStatus(options?: {
  stateDir?: string | null | undefined;
  home?: string | null | undefined;
  env?: Readonly<Record<string, string | undefined>> | null | undefined;
}): RelaySpoolSummary {
  return relaySpoolSummary(options?.stateDir, options?.home, options?.env);
}

function buildGatewayServeArgs(
  runtime: string,
  gatewayPath: string,
  options?: GatewayServeOptions,
): string[] {
  const cmd = [
    runtime,
    gatewayPath,
    "--listen",
    options?.listen ?? DEFAULT_GATEWAY_LISTEN,
    "--upstream",
    options?.upstream ?? DEFAULT_SIGNOZ_UPSTREAM,
  ];
  if (options?.noPromptExport) cmd.push("--no-prompt-export");
  if (options?.noCanonicalV1) cmd.push("--no-canonical-v1");
  return cmd;
}

function runForegroundCommand(
  cmd: readonly string[],
  runner?: CommandRunner,
): number {
  if (runner) return runner(cmd).returncode;
  const [exe, ...args] = cmd;
  const completed = spawnSync(exe!, args, { stdio: "inherit" });
  if (completed.error) throw completed.error;
  return completed.status ?? 1;
}

export function serveGateway(
  home: string,
  options?: GatewayServeOptions,
): GatewayServeResult {
  const runtime = resolveJsRuntime(options?.locate ?? whichBinary);
  const gatewayPath = join(home, GATEWAY_REL_PATH);
  if (!isRegularFile(gatewayPath)) installGatewayBundle(home);
  const cmd = buildGatewayServeArgs(runtime, gatewayPath, options);
  const returncode = runForegroundCommand(cmd, options?.runner);
  return { returncode, config_path: options?.configPath ?? "" };
}
