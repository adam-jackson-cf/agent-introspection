/**
 * Zero-dependency macOS launchd and Linux systemd user service installer for
 * `relay.mjs` and `gateway.mjs`.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeManagedFile, type ManagedFileResult } from "./file-edit";

export interface ServiceUnitSpec {
  home: string;
  label: string;
  unitName: string;
  description: string;
  programArgs: string[];
  logDir: string;
  env?: Record<string, string>;
  platform?: string;
  dryRun?: boolean;
  activate?: boolean;
}

export interface ServiceUnitResult {
  path: string;
  platform: string;
  file: ManagedFileResult;
  state: string;
}

export function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeSystemdUnitLine(value: string): string {
  return value.replaceAll("\0", " ").replace(/[\r\n]+/g, " ");
}

function escapeSystemdEnvEntry(key: string, value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`invalid systemd environment variable name: ${key}`);
  }
  if (value.includes("\r") || value.includes("\n") || value.includes("\0")) {
    throw new Error(
      `systemd environment value for ${key} must not contain newlines or NUL bytes`,
    );
  }
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%");
  return `Environment="${key}=${escaped}"`;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function renderLaunchdPlist(options: {
  label: string;
  programArgs: readonly string[];
  logDir: string;
  env?: Readonly<Record<string, string>> | null;
}): string {
  const argsXml = options.programArgs
    .map((arg) => `        <string>${xmlEscape(arg)}</string>`)
    .join("\n");
  let envBlock = "";
  const envEntries = Object.entries(options.env ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  if (envEntries.length > 0) {
    const pairs = envEntries
      .map(
        ([k, v]) =>
          `        <key>${xmlEscape(k)}</key>\n        <string>${xmlEscape(v)}</string>`,
      )
      .join("\n");
    envBlock = `    <key>EnvironmentVariables</key>\n    <dict>\n${pairs}\n    </dict>\n`;
  }
  const outLog = xmlEscape(join(options.logDir, `${options.label}.out.log`));
  const errLog = xmlEscape(join(options.logDir, `${options.label}.err.log`));
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
    '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    "<dict>\n" +
    `    <key>Label</key>\n    <string>${xmlEscape(options.label)}</string>\n` +
    envBlock +
    `    <key>ProgramArguments</key>\n    <array>\n${argsXml}\n    </array>\n` +
    "    <key>RunAtLoad</key>\n    <true/>\n" +
    "    <key>KeepAlive</key>\n    <true/>\n" +
    "    <key>ThrottleInterval</key>\n    <integer>5</integer>\n" +
    `    <key>StandardOutPath</key>\n    <string>${outLog}</string>\n` +
    `    <key>StandardErrorPath</key>\n    <string>${errLog}</string>\n` +
    "</dict>\n" +
    "</plist>\n"
  );
}

export function renderSystemdUnit(options: {
  description: string;
  execStart: readonly string[];
  env?: Readonly<Record<string, string>> | null;
}): string {
  const cmd = options.execStart.map(shellQuote).join(" ");
  const envLines = Object.entries(options.env ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => escapeSystemdEnvEntry(k, v));
  return [
    "[Unit]",
    `Description=${escapeSystemdUnitLine(options.description)}`,
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    ...envLines,
    `ExecStart=${cmd}`,
    "Restart=on-failure",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function runCmdStatus(cmd: string, args: string[]): number | null {
  try {
    execFileSync(cmd, args, { stdio: "ignore", timeout: 10_000 });
    return 0;
  } catch (err) {
    const e = err as { status?: unknown; code?: unknown };
    if (e.code === "ENOENT") return null;
    return typeof e.status === "number" ? e.status : 1;
  }
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function activateLaunchd(label: string, servicePath: string): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  runCmdStatus("launchctl", ["bootout", `gui/${uid}/${label}`]);
  let rc = runCmdStatus("launchctl", ["bootstrap", `gui/${uid}`, servicePath]);
  for (let attempt = 0; rc === 5 && attempt < 5; attempt += 1) {
    sleepSyncMs(300);
    rc = runCmdStatus("launchctl", ["bootstrap", `gui/${uid}`, servicePath]);
  }
  if (rc === null) return "activation_unavailable";
  return rc === 0 ? "active" : `activation_failed(${rc})`;
}

function activateSystemd(unitName: string): string {
  const reload = runCmdStatus("systemctl", ["--user", "daemon-reload"]);
  if (reload === null) return "activation_unavailable";
  if (reload !== 0) return `activation_unavailable(${reload})`;
  const en = runCmdStatus("systemctl", [
    "--user",
    "enable",
    `${unitName}.service`,
  ]);
  if (en !== 0) return `activation_failed(${en ?? "enoent"})`;
  const restart = runCmdStatus("systemctl", [
    "--user",
    "restart",
    `${unitName}.service`,
  ]);
  return restart === 0 ? "active" : `restart_failed(${restart ?? "enoent"})`;
}

function activateServiceUnit(
  plat: string,
  label: string,
  unitName: string,
  servicePath: string,
): string {
  return plat === "darwin"
    ? activateLaunchd(label, servicePath)
    : activateSystemd(unitName);
}

export function stableRuntimePath(execPath = process.execPath): string {
  const m =
    /^(\/opt\/homebrew|\/usr\/local)\/Cellar\/[^/]+\/[^/]+\/bin\/([^/]+)$/.exec(
      execPath,
    );
  if (m?.[1] && m[2]) {
    const symlink = join(m[1], "bin", m[2]);
    if (existsSync(symlink)) return symlink;
  }
  return execPath;
}

export function serviceUnitPath(
  home: string,
  label: string,
  unitName: string,
  platform: string = process.platform,
): string {
  if (platform === "darwin") {
    return join(home, "Library", "LaunchAgents", `${label}.plist`);
  }
  return join(home, ".config", "systemd", "user", `${unitName}.service`);
}

export function installServiceUnit(spec: ServiceUnitSpec): ServiceUnitResult {
  const plat = spec.platform ?? process.platform;
  const dryRun = spec.dryRun ?? false;
  const activate = spec.activate ?? true;
  const target = serviceUnitPath(spec.home, spec.label, spec.unitName, plat);
  let content: string;
  if (plat === "darwin") {
    if (!dryRun) mkdirSync(spec.logDir, { recursive: true });
    content = renderLaunchdPlist({
      label: spec.label,
      programArgs: spec.programArgs,
      logDir: spec.logDir,
      ...(spec.env ? { env: spec.env } : {}),
    });
  } else {
    content = renderSystemdUnit({
      description: spec.description,
      execStart: spec.programArgs,
      ...(spec.env ? { env: spec.env } : {}),
    });
  }
  const file = writeManagedFile({
    target,
    content,
    mode: 0o644,
    dryRun,
  });
  const state = dryRun
    ? "dry_run"
    : activate
      ? activateServiceUnit(plat, spec.label, spec.unitName, target)
      : "installed";
  return { path: target, platform: plat, file, state };
}

function deactivateServiceUnit(
  plat: string,
  label: string,
  unitName: string,
): void {
  if (plat === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    runCmdStatus("launchctl", ["bootout", `gui/${uid}/${label}`]);
    return;
  }
  runCmdStatus("systemctl", [
    "--user",
    "disable",
    "--now",
    `${unitName}.service`,
  ]);
}

export function removeServiceUnit(options: {
  home: string;
  label: string;
  unitName: string;
  platform?: string;
  dryRun?: boolean;
  activate?: boolean;
}): { path: string; action: "remove" | "unchanged"; state: string } {
  const plat = options.platform ?? process.platform;
  const dryRun = options.dryRun ?? false;
  const activate = options.activate ?? true;
  const target = serviceUnitPath(
    options.home,
    options.label,
    options.unitName,
    plat,
  );
  if (!existsSync(target)) {
    return { path: target, action: "unchanged", state: "absent" };
  }
  if (dryRun) {
    return { path: target, action: "remove", state: "dry_run" };
  }
  if (activate) deactivateServiceUnit(plat, options.label, options.unitName);
  unlinkSync(target);
  if (activate && plat !== "darwin") {
    runCmdStatus("systemctl", ["--user", "daemon-reload"]);
  }
  return { path: target, action: "remove", state: "removed" };
}
