/**
 * Schedule constants, launchd plist / systemd unit rendering, and rotating sync logger.
 * Ported from `src/agent_introspection/host/schedule.py`.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const LABEL = "dev.agent-introspection.sync";
export const LEGACY_LABEL = "com.adamjackson.agent-introspection.sync";
export const UNIT = "agent-introspection-sync";
export const SERVICE_NAME = `${UNIT}.service`;
export const TIMER_NAME = `${UNIT}.timer`;
export const LINGER = "/var/lib/systemd/linger";
export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_FILES = 3;
export const INTERVAL_SECONDS = 60;
export const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] as const;
export const SCHEDULERS: Readonly<Record<string, "launchd" | "systemd">> = {
  darwin: "launchd",
  linux: "systemd",
};
export const SCHEDULER_TIMEOUT_SECONDS = 30;

export type PlistValue =
  | string
  | number
  | boolean
  | readonly PlistValue[]
  | { readonly [key: string]: PlistValue };

export function launchAgentsDir(home?: string): string {
  return join(home ?? homedir(), "Library", "LaunchAgents");
}

export function plistFile(home?: string): string {
  return join(launchAgentsDir(home), `${LABEL}.plist`);
}

export function legacyPlistFile(home?: string): string {
  return join(launchAgentsDir(home), `${LEGACY_LABEL}.plist`);
}

export function systemdUnitsDir(home?: string): string {
  return join(home ?? homedir(), ".config", "systemd", "user");
}

export function serviceFile(home?: string): string {
  return join(systemdUnitsDir(home), SERVICE_NAME);
}

export function timerFile(home?: string): string {
  return join(systemdUnitsDir(home), TIMER_NAME);
}

export function logFile(home?: string): string {
  return join(
    home ?? homedir(),
    ".local",
    "share",
    "agent-introspection",
    "sync.log",
  );
}

export function launchdLogFile(home?: string): string {
  return join(dirname(logFile(home)), "sync-launchd.log");
}

export function backupsDir(home?: string): string {
  return join(dirname(logFile(home)), "schedule-backups");
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderPlistValue(value: PlistValue, indent: string): string {
  if (typeof value === "boolean") {
    return `${indent}${value ? "<true/>" : "<false/>"}`;
  }
  if (typeof value === "number") {
    return `${indent}<integer>${Math.trunc(value)}</integer>`;
  }
  if (typeof value === "string") {
    return `${indent}<string>${xmlEscape(value)}</string>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    const items = value
      .map((item) => renderPlistValue(item, `${indent}\t`))
      .join("\n");
    return `${indent}<array>\n${items}\n${indent}</array>`;
  }
  const entries = Object.keys(value).sort();
  if (entries.length === 0) return `${indent}<dict/>`;
  const dict = value as Readonly<Record<string, PlistValue>>;
  const body = entries
    .map(
      (key) =>
        `${indent}\t<key>${xmlEscape(key)}</key>\n${renderPlistValue(dict[key]!, `${indent}\t`)}`,
    )
    .join("\n");
  return `${indent}<dict>\n${body}\n${indent}</dict>`;
}

/** Render an Apple XML PropertyList matching Python `plistlib.dumps`. */
export function renderPlistXml(
  document: Readonly<Record<string, PlistValue>>,
): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
    '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    `${renderPlistValue(document, "")}\n` +
    "</plist>\n"
  );
}

function dedupeStrings(values: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function programArguments(
  executable: string | readonly string[],
  config?: string | null,
): string[] {
  const prefix = typeof executable === "string" ? [executable] : executable;
  const selected = config != null ? ["--config", config] : [];
  return [...prefix, ...selected, "facts", "sync", "--log"];
}

export function plist(
  executable: string | readonly string[],
  pathDirs: Iterable<string>,
  config?: string | null,
  home?: string,
): string {
  const log = launchdLogFile(home);
  return renderPlistXml({
    Label: LABEL,
    ProgramArguments: programArguments(executable, config),
    StartInterval: INTERVAL_SECONDS,
    RunAtLoad: true,
    EnvironmentVariables: { PATH: dedupeStrings(pathDirs).join(":") },
    StandardOutPath: log,
    StandardErrorPath: log,
  });
}

export function unitQuote(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%");
  return `"${escaped}"`;
}

export function serviceUnit(
  executable: string | readonly string[],
  pathDirs: Iterable<string>,
  config?: string | null,
): string {
  const command = programArguments(executable, config)
    .map((argument) => unitQuote(argument).replaceAll("$", () => "$$"))
    .join(" ");
  const pathVal = unitQuote(`PATH=${dedupeStrings(pathDirs).join(":")}`);
  return (
    "[Unit]\n" +
    "Description=Agent Introspection facts sync on the SigNoz host\n" +
    "\n" +
    "[Service]\n" +
    "Type=oneshot\n" +
    `Environment=${pathVal}\n` +
    `ExecStart=${command}\n`
  );
}

export function timerUnit(): string {
  return (
    "[Unit]\n" +
    "Description=Run Agent Introspection facts sync every minute\n" +
    "\n" +
    "[Timer]\n" +
    "OnCalendar=minutely\n" +
    "AccuracySec=1s\n" +
    "Persistent=true\n" +
    `Unit=${SERVICE_NAME}\n` +
    "\n" +
    "[Install]\n" +
    "WantedBy=timers.target\n"
  );
}

function rotateLog(filePath: string): void {
  if (!existsSync(filePath) || statSync(filePath).size < LOG_MAX_BYTES) {
    return;
  }
  const dir = dirname(filePath);
  const name = basename(filePath);
  for (let index = LOG_FILES - 1; index >= 1; index -= 1) {
    const source = index === 1 ? filePath : join(dir, `${name}.${index - 1}`);
    if (existsSync(source)) {
      renameSync(source, join(dir, `${name}.${index}`));
    }
  }
}

function formatUtcStamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function splitMessageLines(message: string): string[] {
  if (message === "") return [""];
  const trimmed = message.replace(/(?:\r\n|\r|\n)$/, "");
  return trimmed.split(/\r\n|\r|\n/);
}

/** Append timestamped UTC log lines with size-based rotation and stderr fallback. */
export function logLine(
  message: string,
  path?: string | null,
  now?: Date | null,
): void {
  const target = path ?? logFile();
  const stamp = formatUtcStamp(now ?? new Date());
  const text = splitMessageLines(message)
    .map((line) => `${stamp} ${line}\n`)
    .join("");
  try {
    mkdirSync(dirname(target), { recursive: true });
    rotateLog(target);
    appendFileSync(target, text, "utf8");
  } catch {
    process.stderr.write(text);
  }
}
