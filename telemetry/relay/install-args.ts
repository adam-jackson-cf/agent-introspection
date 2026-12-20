/**
 * CLI argument parsing and command entrypoints for `relay.mjs install` / `uninstall`,
 * plus safe error logging helper for `relay.mjs`.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  redactCoreSecrets,
  redactHomePaths,
  type RelayConfig,
  type RelayDeliveryMode,
} from "../protocol/config";
import {
  installRelaySelf,
  uninstallRelaySelf,
  type RelaySelfInstallOptions,
} from "./install";

const STRING_FLAG_HANDLERS: Record<
  string,
  (opts: RelaySelfInstallOptions, val: string) => void
> = {
  endpoint: (o, v) => {
    o.endpoint = v;
  },
  mode: (o, v) => {
    if (v !== "gateway" && v !== "direct_otlp") {
      throw new Error(`--mode must be "gateway" or "direct_otlp" (got ${v})`);
    }
    o.mode = v as RelayDeliveryMode;
  },
  harness: (o, v) => {
    o.harnesses = [...(o.harnesses ?? []), v];
  },
  "proxy-listen": (o, v) => {
    o.proxyListen = v;
  },
  "proxy-upstream": (o, v) => {
    o.proxyUpstream = v;
  },
  "host-id": (o, v) => {
    o.hostId = v;
  },
  config: (o, v) => {
    o.configPath = v;
  },
  runtime: (o, v) => {
    o.runtime = v;
  },
  "auth-token-env": (o, v) => {
    o.authTokenEnv = v;
  },
  "auth-token-file": (o, v) => {
    o.authTokenFile = v;
  },
  "auth-token-command": (o, v) => {
    o.authTokenCommand = v.split(/\s+/).filter(Boolean);
  },
  "ca-file": (o, v) => {
    o.caFile = v;
  },
  "cert-file": (o, v) => {
    o.certFile = v;
  },
  "key-file": (o, v) => {
    o.keyFile = v;
  },
};

function applyBoolFlag(opts: RelaySelfInstallOptions, key: string): void {
  if (key === "proxy") opts.proxy = true;
  else if (key === "prompt-export") opts.promptExport = true;
  else if (key === "save-auth-token") opts.saveAuthToken = true;
  else if (key === "no-service") opts.installService = false;
  else if (key === "no-activate") opts.activate = false;
  else if (key === "dry-run") opts.dryRun = true;
  else throw new Error(`unknown install flag: --${key}`);
}

function consumeFlag(
  argv: string[],
  index: number,
  opts: RelaySelfInstallOptions,
): number {
  const arg = argv[index]!;
  const eqIdx = arg.indexOf("=");
  const key = eqIdx > 2 ? arg.slice(2, eqIdx) : arg.slice(2);
  const handler = STRING_FLAG_HANDLERS[key];
  if (!handler) {
    applyBoolFlag(opts, key);
    return 0;
  }
  const val = eqIdx > 2 ? arg.slice(eqIdx + 1) : argv[index + 1];
  if (!val || (eqIdx === -1 && val.startsWith("--"))) {
    throw new Error(`--${key} requires a value`);
  }
  handler(opts, val);
  return eqIdx === -1 ? 1 : 0;
}

export function parseRelayInstallArgs(
  argv: string[],
  sourceScriptPath?: string,
): RelaySelfInstallOptions {
  const opts: RelaySelfInstallOptions = sourceScriptPath
    ? { sourceScriptPath }
    : {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i]!.startsWith("--")) continue;
    i += consumeFlag(argv, i, opts);
  }
  return opts;
}

export function runInstallCli(argv: string[], sourceScriptPath: string): void {
  const opts = parseRelayInstallArgs(argv, sourceScriptPath);
  const report = installRelaySelf(opts);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

export function runUninstallCli(argv: string[]): void {
  const report = uninstallRelaySelf({
    dryRun: argv.includes("--dry-run"),
    activate: !argv.includes("--no-activate"),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

const MAX_STDIN_BYTES = 2 * 1024 * 1024;
const STDIN_TIMEOUT_MS = 1500;

export function readBoundedStdin(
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

export function parseJsonPayload(raw: string): Record<string, unknown> {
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

export function formatSafeRelayError(err: unknown): string {
  const name = err instanceof Error && err.name ? err.name : "Error";
  const code =
    err &&
    typeof err === "object" &&
    typeof (err as NodeJS.ErrnoException).code === "string"
      ? (err as NodeJS.ErrnoException).code!
      : "";
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const cleanMessage = redactHomePaths(redactCoreSecrets(rawMessage, true))
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 300);
  const prefix = code ? `${name}[${code}]` : name;
  return cleanMessage ? `${prefix}: ${cleanMessage}` : prefix;
}

export function logRelayError(
  config: RelayConfig,
  scope: string,
  err: unknown,
): void {
  try {
    const logPath = join(config.stateDir, "relay.log");
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    appendFileSync(
      logPath,
      `${new Date().toISOString()} ${scope} ${formatSafeRelayError(err)}\n`,
      {
        encoding: "utf8",
        mode: 0o600,
      },
    );
  } catch {
    // never block or throw from hook logging
  }
}
