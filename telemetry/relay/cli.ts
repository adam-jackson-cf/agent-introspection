#!/usr/bin/env node
/**
 * Single-file zero-dependency host relay entrypoint (`relay.mjs`).
 *
 * Subcommands:
 *   relay.mjs hook <claude-code|omp|agy> <event> [--config <path>] [--no-flush]
 *   relay.mjs statusline agy [--config <path>]
 *   relay.mjs flush [--config <path>] [--heartbeat]
 *   relay.mjs spool status [--config <path>]
 *   relay.mjs proxy [--config <path>] [--listen <host:port>] [--upstream <url>]
 *   relay.mjs doctor [--config <path>] [--offline]
 *   relay.mjs version
 *
 * Also exports direct ESM helpers (`emitOmpEventDirect`, `emitOmpPromptDirect`)
 * so Oh-My-Pi's extension can import `relay.mjs` in-process without forking.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agyPassiveStdout,
  processAgyHookEvent,
  processAgyStatusline,
} from "./capture/agy";
import { normalizeClaudeHook } from "./capture/claude";
import {
  emitOmpEventDirect,
  emitOmpPromptDirect,
  normalizeOmpHook,
} from "./capture/omp";
import {
  TELEMETRY_VERSION,
  loadRelayConfig,
  redactCoreSecrets,
  redactHomePaths,
  type RelayConfig,
} from "../protocol/config";
import { runDoctor } from "./doctor";
import { startRelayProxy } from "./proxy";
import {
  buildSpoolStatusRecord,
  flushSpool,
  getSpoolSummary,
  spawnBackgroundFlush,
  writeSpoolItem,
} from "./spool";

export { emitOmpEventDirect, emitOmpPromptDirect, loadRelayConfig };

const MAX_STDIN_BYTES = 2 * 1024 * 1024;
const STDIN_TIMEOUT_MS = 1500;

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (
      key === "config" ||
      key === "listen" ||
      key === "upstream" ||
      key === "event"
    ) {
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
        continue;
      }
    }
    flags[key] = true;
  }
  return { positionals, flags };
}

function readBoundedStdin(
  maxBytes = MAX_STDIN_BYTES,
  timeoutMs = STDIN_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners();
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.on("data", (chunk: Buffer | string) => {
      const buf =
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (total < maxBytes) {
        const take = Math.min(buf.length, maxBytes - total);
        chunks.push(take === buf.length ? buf : buf.subarray(0, take));
        total += take;
      }
      if (total >= maxBytes) finish();
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
    process.stdin.resume();
  });
}

function parseJsonPayload(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function logRelayError(config: RelayConfig, scope: string, err: unknown): void {
  try {
    const logPath = join(config.stateDir, "relay.log");
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    const name = err instanceof Error ? err.name : "Error";
    appendFileSync(logPath, `${new Date().toISOString()} ${scope} ${name}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // never block or throw from hook logging
  }
}

function currentScriptPath(): string {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return process.argv[1] ?? "";
  }
}

function enqueueHookRecords(
  harness: string,
  event: string,
  payload: Record<string, unknown>,
  config: RelayConfig,
): number {
  if (harness === "claude-code") {
    const records = normalizeClaudeHook(event, payload, config);
    for (const rec of records) writeSpoolItem(config, "hook_event", rec);
    return records.length;
  }
  if (harness === "omp") {
    const records = normalizeOmpHook(event, payload);
    for (const rec of records) writeSpoolItem(config, "hook_event", rec);
    return records.length;
  }
  if (harness === "agy") {
    const res = processAgyHookEvent(payload, config, { eventOverride: event });
    return res.spansEnqueued + res.logsEnqueued;
  }
  return 0;
}

async function runHookCommand(
  harness: string,
  event: string,
  config: RelayConfig,
  noFlush: boolean,
): Promise<void> {
  const passiveOut = harness === "agy" ? agyPassiveStdout(event) : "";
  try {
    const payload = parseJsonPayload(await readBoundedStdin());
    const enqueued = enqueueHookRecords(harness, event, payload, config);
    if (enqueued > 0 && !noFlush) {
      spawnBackgroundFlush(currentScriptPath(), config.configPath);
    }
  } catch (err) {
    logRelayError(config, `hook:${harness}:${event}`, err);
  } finally {
    if (passiveOut) process.stdout.write(passiveOut);
    process.exitCode = 0;
  }
}

async function runStatuslineCommand(config: RelayConfig): Promise<void> {
  try {
    const raw = await readBoundedStdin();
    const payload = parseJsonPayload(raw);
    processAgyStatusline(payload, config);
  } catch (err) {
    logRelayError(config, "statusline:agy", err);
  } finally {
    process.exitCode = 0;
  }
}

async function runFlushCommand(
  config: RelayConfig,
  heartbeat: boolean,
): Promise<void> {
  if (heartbeat) {
    writeSpoolItem(config, "spool_status", buildSpoolStatusRecord(config));
  }
  const outcome = await flushSpool(config);
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
}

async function runProxyCommand(
  config: RelayConfig,
  flags: Record<string, string | boolean>,
): Promise<void> {
  const effective: RelayConfig = {
    ...config,
    otlpProxy: {
      ...config.otlpProxy,
      enabled: true,
      listen:
        typeof flags["listen"] === "string"
          ? flags["listen"]
          : config.otlpProxy.listen,
      upstream:
        typeof flags["upstream"] === "string"
          ? flags["upstream"]
          : config.otlpProxy.upstream,
    },
  };
  const running = await startRelayProxy(effective, {
    enableSocket: flags["socket"] === true,
  });
  process.stdout.write(
    `${JSON.stringify({ status: "listening", url: running.url, upstream: effective.otlpProxy.upstream })}\n`,
  );
  const shutdown = () => {
    running.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function dispatchCommand(
  cmd: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  config: RelayConfig,
): Promise<boolean> {
  if (cmd === "version" || cmd === "--version") {
    process.stdout.write(`agent-introspection-relay ${TELEMETRY_VERSION}\n`);
    return true;
  }
  if (cmd === "hook") {
    const event =
      positionals[2] ??
      (typeof flags["event"] === "string" ? flags["event"] : "");
    await runHookCommand(
      positionals[1] ?? "",
      event,
      config,
      flags["no-flush"] === true,
    );
    return true;
  }
  if (cmd === "statusline") {
    await runStatuslineCommand(config);
    return true;
  }
  if (cmd === "flush") {
    await runFlushCommand(config, flags["heartbeat"] === true);
    return true;
  }
  return dispatchAdminCommand(cmd, positionals, flags, config);
}

async function dispatchAdminCommand(
  cmd: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  config: RelayConfig,
): Promise<boolean> {
  if (cmd === "spool" && positionals[1] === "status") {
    process.stdout.write(
      `${JSON.stringify(getSpoolSummary(config.stateDir), null, 2)}\n`,
    );
    return true;
  }
  if (cmd === "proxy") {
    await runProxyCommand(config, flags);
    return true;
  }
  if (cmd === "doctor") {
    const report = await runDoctor(config, {
      checkNetwork: flags["offline"] !== true,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.passed ? 0 : 1;
    return true;
  }
  return false;
}

export async function main(
  argv: string[] = process.argv.slice(2),
): Promise<void> {
  const { positionals, flags } = parseArgs(argv);
  const configPath =
    typeof flags["config"] === "string" ? flags["config"] : undefined;
  const config = loadRelayConfig(configPath ? { configPath } : {});
  const handled = await dispatchCommand(
    positionals[0] ?? "",
    positionals,
    flags,
    config,
  );
  if (!handled) {
    process.stderr.write(
      "Usage: relay.mjs <hook|statusline|flush|spool status|proxy|doctor|version>\n",
    );
    process.exitCode = 2;
  }
}

function isPassiveCommand(argv: string[]): boolean {
  const { positionals } = parseArgs(argv);
  const cmd = positionals[0] ?? "";
  return cmd === "hook" || cmd === "statusline";
}

function formatSafeCliError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactHomePaths(redactCoreSecrets(raw, true)).slice(0, 300);
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("relay.mjs") ||
    process.argv[1].endsWith("cli.ts") ||
    fileURLToPath(import.meta.url) === process.argv[1]);

if (isDirectEntry) {
  const cliArgv = process.argv.slice(2);
  main(cliArgv).catch((err: unknown) => {
    if (isPassiveCommand(cliArgv)) {
      process.exitCode = 0;
      return;
    }
    process.stderr.write(`relay error: ${formatSafeCliError(err)}\n`);
    process.exitCode = 1;
  });
}
