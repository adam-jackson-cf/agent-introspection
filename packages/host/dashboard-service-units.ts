/**
 * Dashboard service build step and launchd/systemd unit rendering & startup.
 * Ported from `src/agent_introspection/host/dashboard_service.py`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { AppConfig } from "../core/config";
import {
  LABEL,
  logFile,
  plistFile,
  serviceFile,
  type BunProgram,
} from "./dashboard-service-probe";
import {
  launchdDomain,
  launchdLoaded,
  type SchedulerHost,
} from "./schedule-host";
import { renderPlistXml, SYSTEM_PATH, unitQuote } from "./schedule-units";

export function build(
  directory: string,
  bun: string,
  program: BunProgram,
): void {
  const steps: ReadonlyArray<readonly string[]> = [
    ["install", "--frozen-lockfile"],
    ["run", "build"],
  ];
  for (const step of steps) {
    const result = program.run([bun, ...step], directory);
    if (result.returncode !== 0) {
      const output = (result.stderr || result.stdout).trim();
      const lines = output ? output.split(/\r?\n/) : [];
      const tail = lines.length > 0 ? lines[lines.length - 1] : "";
      throw new Error(`bun ${step.join(" ")} failed: ${tail}`);
    }
  }
}

function serviceEnvironment(
  settings: AppConfig,
  bun: string,
  config?: string | null,
): Record<string, string> {
  const uniquePath = [...new Set([dirname(bun), ...SYSTEM_PATH])].join(":");
  const environment: Record<string, string> = { PATH: uniquePath };
  if (settings.signoz.clickhouseUser !== "default") {
    environment["INTROSPECTION_CLICKHOUSE_USER"] =
      settings.signoz.clickhouseUser;
  }
  if (config != null) {
    environment["AGENT_INTROSPECTION_CONFIG"] = config;
  }
  return environment;
}

export function plist(
  settings: AppConfig,
  directory: string,
  bun: string,
  config?: string | null,
  options?: { entry?: string | undefined; home?: string | undefined },
): string {
  const entry = options?.entry ?? "server.ts";
  const log = logFile(options?.home);
  return renderPlistXml({
    Label: LABEL,
    ProgramArguments: [bun, entry],
    WorkingDirectory: directory,
    RunAtLoad: true,
    KeepAlive: true,
    EnvironmentVariables: serviceEnvironment(settings, bun, config),
    StandardOutPath: log,
    StandardErrorPath: log,
  });
}

export function serviceUnit(
  settings: AppConfig,
  directory: string,
  bun: string,
  config?: string | null,
  options?: { entry?: string | undefined },
): string {
  const entry = options?.entry ?? "server.ts";
  const env = serviceEnvironment(settings, bun, config);
  const environment = Object.entries(env)
    .map(([name, value]) => `Environment=${unitQuote(`${name}=${value}`)}\n`)
    .join("");
  return (
    "[Unit]\n" +
    "Description=Agent Introspection dashboard\n" +
    "\n" +
    "[Service]\n" +
    "Type=simple\n" +
    `WorkingDirectory=${directory.replaceAll("%", "%%")}\n` +
    environment +
    `ExecStart=${unitQuote(bun).replaceAll("$", () => "$$")} ${entry}\n` +
    "Restart=on-failure\n" +
    "\n" +
    "[Install]\n" +
    "WantedBy=default.target\n"
  );
}

export function startLaunchd(content: string, host: SchedulerHost): void {
  const domain = launchdDomain(host);
  const agent = plistFile(host.home);
  let previous: Buffer | null = null;
  if (launchdLoaded(LABEL, host)) {
    previous = existsSync(agent) ? readFileSync(agent) : null;
    const stopped = host.launchctl("bootout", `${domain}/${LABEL}`);
    if (stopped.returncode !== 0) {
      throw new Error(`could not stop ${LABEL}: ${stopped.stderr.trim()}`);
    }
  }
  mkdirSync(dirname(agent), { recursive: true });
  mkdirSync(dirname(logFile(host.home)), { recursive: true });
  writeFileSync(agent, content, "utf8");
  const started = host.launchctl("bootstrap", domain, agent);
  if (started.returncode !== 0) {
    let restored = "";
    if (previous !== null) {
      writeFileSync(agent, previous);
      const back = host.launchctl("bootstrap", domain, agent).returncode === 0;
      restored = back ? "; the previous service was restored" : "";
    }
    throw new Error(
      `launchctl bootstrap failed: ${started.stderr.trim()}${restored}`,
    );
  }
}

export function startSystemd(content: string, host: SchedulerHost): void {
  const service = serviceFile(host.home);
  const name = basename(service);
  mkdirSync(dirname(service), { recursive: true });
  writeFileSync(service, content, "utf8");
  const steps: ReadonlyArray<readonly string[]> = [
    ["daemon-reload"],
    ["enable", name],
    ["restart", name],
  ];
  for (const command of steps) {
    const result = host.systemctl(...command);
    if (result.returncode !== 0) {
      throw new Error(
        `systemctl --user ${command.join(" ")} failed: ${result.stderr.trim()}`,
      );
    }
  }
}
