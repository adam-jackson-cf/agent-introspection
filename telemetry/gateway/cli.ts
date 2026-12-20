#!/usr/bin/env node
/**
 * Single-file zero-dependency Telemetry Gateway CLI entrypoint (`gateway.mjs`).
 *
 * Subcommands:
 *   gateway.mjs [--listen <host:port>] [--upstream <url>] [--auth-token-file <path>]
 *   gateway.mjs serve [same flags]
 *   gateway.mjs install [--listen ...] [--upstream ...] [--service] [--dry-run]
 *   gateway.mjs uninstall [--dry-run]
 *   gateway.mjs version
 */

import { fileURLToPath } from "node:url";
import { TELEMETRY_VERSION } from "../protocol/config";
import {
  installGatewaySelf,
  parseGatewayInstallArgs,
  uninstallGatewaySelf,
} from "./install";
import { parseServerCli, startGatewayServer } from "./server";

function currentScriptPath(): string {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return process.argv[1] ?? "";
  }
}

export async function runGatewayCli(
  argv: string[] = process.argv.slice(2),
): Promise<void> {
  const first = argv[0] ?? "";
  if (first === "version" || first === "--version") {
    process.stdout.write(`agent-introspection-gateway ${TELEMETRY_VERSION}\n`);
    return;
  }
  if (first === "install") {
    const opts = parseGatewayInstallArgs(argv.slice(1), currentScriptPath());
    const report = installGatewaySelf(opts);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  if (first === "uninstall") {
    const dryRun = argv.includes("--dry-run");
    const activate = !argv.includes("--no-activate");
    const report = uninstallGatewaySelf({ dryRun, activate });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const serverArgv = first === "serve" ? argv.slice(1) : argv;
  const cfg = parseServerCli(serverArgv);
  const running = await startGatewayServer(cfg);
  process.stdout.write(
    `${JSON.stringify({ status: "listening", url: running.url, upstream: cfg.signozCollectorUrl })}\n`,
  );
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => {
      running.server.closeAllConnections?.();
      process.exit(0);
    }, 3000);
    forceTimer.unref();
    running.close().finally(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("gateway.mjs") ||
    process.argv[1].endsWith("cli.ts") ||
    fileURLToPath(import.meta.url) === process.argv[1]);

if (isDirectEntry) {
  runGatewayCli().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`gateway error: ${msg}\n`);
    process.exitCode = 1;
  });
}
