/**
 * Configuration parser and loader for Agent Introspection.
 * Exact TypeScript port of `src/agent_introspection/foundation/config.py`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  ALLOWED_ROOT_KEYS,
  ConfigurationError,
  DASHBOARD_KEYS,
  HARNESSES_KEYS,
  isIdentifier,
  isLocalHost,
  isRecord,
  LABELS_KEYS,
  MACHINE_KEYS,
  MAX_PORT,
  OTLP_GRPC_PORT,
  OTLP_HTTP_PORT,
  rejectUnknown,
  retiredPaths,
  SIGNOZ_KEYS,
  validateArgv,
  validateCollectorUrl,
  validateHttpUrl,
  validateNonEmptyString,
  validateOtlpUrl,
  validatePort,
} from "./config-validators";
import { parseToml, TomlParseError } from "./toml";

export {
  ConfigurationError,
  isLocalHost,
  MAX_PORT,
  OTLP_GRPC_PORT,
  OTLP_HTTP_PORT,
  retiredPaths,
};

export const DEFAULT_OTLP_ENDPOINT = `http://127.0.0.1:${OTLP_HTTP_PORT}`;
export const DEFAULT_CLICKHOUSE_URL = "http://127.0.0.1:8123";
export const DEFAULT_CLICKHOUSE_USER = "default";
export const DEFAULT_HARNESSES = ["claude-code", "codex"] as const;
export const DEFAULT_DASHBOARD_PORT = 4173;

export const MachineRole = {
  HOST: "host",
  ADDITIONAL: "additional",
} as const;
export type MachineRole = (typeof MachineRole)[keyof typeof MachineRole];

export interface SigNozConfig {
  readonly clickhouseUrl: string;
  readonly clickhouseUser: string;
  readonly clickhousePasswordEnv: string | null;
  readonly clickhousePasswordCommand: readonly string[] | null;
  readonly otlpEndpoint: string | null;
  readonly allowRemoteClickhouse: boolean;
}

export interface DashboardConfig {
  readonly port: number;
}

export interface MachineConfig {
  readonly role: MachineRole;
  readonly exportEndpoint: string | null;
  readonly additional: boolean;
}

export interface AppConfig {
  readonly signoz: SigNozConfig;
  readonly machine: MachineConfig;
  readonly dashboard: DashboardConfig;
  readonly harnessesEnabled: readonly string[];
  readonly labelsTypesafeKeyCommand: readonly string[] | null;
}

const DEFAULT_SIGNOZ: SigNozConfig = {
  clickhouseUrl: DEFAULT_CLICKHOUSE_URL,
  clickhouseUser: DEFAULT_CLICKHOUSE_USER,
  clickhousePasswordEnv: null,
  clickhousePasswordCommand: null,
  otlpEndpoint: null,
  allowRemoteClickhouse: false,
};

const DEFAULT_MACHINE: MachineConfig = {
  role: MachineRole.HOST,
  exportEndpoint: null,
  additional: false,
};

function expandHome(inputPath: string): string {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function defaultConfigPath(): string {
  return join(homedir(), ".config", "agent-introspection", "config.toml");
}

export function dataDir(): string {
  return join(homedir(), ".local", "share", "agent-introspection");
}

export function collectorEndpoint(config: AppConfig): string | null {
  if (config.machine.additional) return config.machine.exportEndpoint;
  return config.signoz.otlpEndpoint;
}

export function otlpLogsEndpoint(config: AppConfig): string {
  const base = (collectorEndpoint(config) ?? DEFAULT_OTLP_ENDPOINT).replace(
    /\/+$/,
    "",
  );
  return `${base}/v1/logs`;
}

export function requireHost(config: AppConfig, need: string): void {
  if (config.machine.additional) {
    throw new ConfigurationError(
      `${need}, which this additional machine ([machine] role = "additional") does ` +
        "not have: run the command on the host. Here, `agent-introspection relay flush` " +
        "sends this machine's records and `agent-introspection doctor` checks its setup",
    );
  }
}

function parseMachine(machine: Record<string, unknown>): MachineConfig {
  const roleValue = Object.hasOwn(machine, "role")
    ? machine["role"]
    : MachineRole.HOST;
  if (roleValue !== MachineRole.HOST && roleValue !== MachineRole.ADDITIONAL) {
    throw new ConfigurationError('machine.role must be "host" or "additional"');
  }
  if (roleValue === MachineRole.HOST) {
    if (Object.hasOwn(machine, "export_endpoint")) {
      throw new ConfigurationError(
        'machine.export_endpoint applies only to role = "additional"; the host\'s ' +
          "harnesses export to [signoz] otlp_endpoint",
      );
    }
    return DEFAULT_MACHINE;
  }
  if (!Object.hasOwn(machine, "export_endpoint")) {
    throw new ConfigurationError(
      'machine.export_endpoint is required for role = "additional": the host ' +
        "collector's OTLP/HTTP base URL, such as http://<host>:4318",
    );
  }
  const field = "machine.export_endpoint";
  const endpoint = validateCollectorUrl(
    validateOtlpUrl(machine["export_endpoint"], field),
    field,
  );
  return {
    role: roleValue,
    exportEndpoint: endpoint.replace(/\/+$/, ""),
    additional: true,
  };
}

function parsePasswordEnv(signoz: Record<string, unknown>): string | null {
  const raw = signoz["clickhouse_password_env"];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !isIdentifier(raw)) {
    throw new ConfigurationError(
      "signoz.clickhouse_password_env must name an environment variable, not hold a secret",
    );
  }
  return raw;
}

function parseSigNoz(signoz: Record<string, unknown>): SigNozConfig {
  const passwordEnv = parsePasswordEnv(signoz);
  const command = Object.hasOwn(signoz, "clickhouse_password_command")
    ? validateArgv(
        signoz["clickhouse_password_command"],
        "signoz.clickhouse_password_command",
      )
    : null;
  if (command !== null && passwordEnv !== null) {
    throw new ConfigurationError(
      "signoz: set clickhouse_password_env or clickhouse_password_command, not both",
    );
  }
  const allowRemote = Object.hasOwn(signoz, "allow_remote_clickhouse")
    ? signoz["allow_remote_clickhouse"]
    : false;
  if (typeof allowRemote !== "boolean") {
    throw new ConfigurationError(
      "signoz.allow_remote_clickhouse must be a boolean",
    );
  }
  const otlpEndpoint = Object.hasOwn(signoz, "otlp_endpoint")
    ? validateCollectorUrl(
        validateHttpUrl(
          signoz["otlp_endpoint"],
          "signoz.otlp_endpoint",
          allowRemote,
        ),
        "signoz.otlp_endpoint",
      )
    : null;
  return {
    clickhouseUrl: Object.hasOwn(signoz, "clickhouse_url")
      ? validateHttpUrl(
          signoz["clickhouse_url"],
          "signoz.clickhouse_url",
          allowRemote,
        )
      : DEFAULT_SIGNOZ.clickhouseUrl,
    clickhouseUser: Object.hasOwn(signoz, "clickhouse_user")
      ? validateNonEmptyString(
          signoz["clickhouse_user"],
          "signoz.clickhouse_user",
        )
      : DEFAULT_SIGNOZ.clickhouseUser,
    clickhousePasswordEnv: passwordEnv,
    clickhousePasswordCommand: command,
    otlpEndpoint,
    allowRemoteClickhouse: allowRemote,
  };
}

function parseEnabledHarnesses(
  harnesses: Record<string, unknown>,
): readonly string[] {
  if (!Object.hasOwn(harnesses, "enabled")) return [...DEFAULT_HARNESSES];
  const value = harnesses["enabled"];
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((key) => typeof key === "string" && key.trim().length > 0)
  ) {
    throw new ConfigurationError(
      "harnesses.enabled must be a non-empty list of harness keys",
    );
  }
  if (new Set(value).size !== value.length) {
    throw new ConfigurationError(
      "harnesses.enabled lists a harness more than once",
    );
  }
  return [...value];
}

function readTable(
  data: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  if (!Object.hasOwn(data, name)) return {};
  const value = data[name];
  if (!isRecord(value)) {
    throw new ConfigurationError(`${name} must be a TOML table`);
  }
  return value;
}

export function parseConfig(data: Record<string, unknown>): AppConfig {
  rejectUnknown(Object.keys(data), ALLOWED_ROOT_KEYS, "configuration");
  const signoz = readTable(data, "signoz");
  const harnesses = readTable(data, "harnesses");
  rejectUnknown(Object.keys(signoz), SIGNOZ_KEYS, "signoz");
  rejectUnknown(Object.keys(harnesses), HARNESSES_KEYS, "harnesses");
  const labels = readTable(data, "labels");
  if (Object.hasOwn(labels, "openrouter_key_command")) {
    throw new ConfigurationError(
      "labels.openrouter_key_command was replaced by labels.typesafe_key_command " +
        "(direct TypeSafe AI API)",
    );
  }
  rejectUnknown(Object.keys(labels), LABELS_KEYS, "labels");
  const machine = readTable(data, "machine");
  rejectUnknown(Object.keys(machine), MACHINE_KEYS, "machine");
  const dashboard = readTable(data, "dashboard");
  rejectUnknown(Object.keys(dashboard), DASHBOARD_KEYS, "dashboard");
  return {
    signoz: parseSigNoz(signoz),
    machine: parseMachine(machine),
    dashboard: {
      port: Object.hasOwn(dashboard, "port")
        ? validatePort(dashboard["port"], "dashboard.port")
        : DEFAULT_DASHBOARD_PORT,
    },
    harnessesEnabled: parseEnabledHarnesses(harnesses),
    labelsTypesafeKeyCommand: Object.hasOwn(labels, "typesafe_key_command")
      ? validateArgv(
          labels["typesafe_key_command"],
          "labels.typesafe_key_command",
        )
      : null,
  };
}

export function loadConfig(path?: string): AppConfig {
  const configPath =
    path !== undefined ? resolve(expandHome(path)) : defaultConfigPath();
  if (!existsSync(configPath)) {
    if (path !== undefined) {
      throw new ConfigurationError(
        `configuration file does not exist: ${configPath}`,
      );
    }
    return parseConfig({});
  }
  let text: string;
  try {
    if (!statSync(configPath).isFile()) {
      throw new ConfigurationError(
        `configuration path is not a file: ${configPath}`,
      );
    }
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw new ConfigurationError(
      `configuration file cannot be read: ${configPath}`,
      { cause: error },
    );
  }
  let document: Record<string, unknown>;
  try {
    document = parseToml(text);
  } catch (error) {
    if (error instanceof TomlParseError) {
      throw new ConfigurationError(
        `invalid TOML in ${configPath}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
  return parseConfig(document);
}
