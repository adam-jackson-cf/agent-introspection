/**
 * Validation helpers for `packages/core/config.ts`.
 * Mirrors the exact validation semantics and error messages of
 * `src/agent_introspection/foundation/config.py`.
 */

import { isIP } from "node:net";

export const OTLP_HTTP_PORT = 4318;
export const OTLP_GRPC_PORT = 4317;
export const MAX_PORT = 65_535;

export class ConfigurationError extends Error {
  override readonly name = "ConfigurationError";
}

const IDENTIFIER_RE = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const URL_HEAD_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/;
const DIGITS_RE = /^\d+$/;

interface ParsedHttpUrl {
  readonly scheme: string;
  readonly hostname: string;
  readonly hasCredentials: boolean;
  readonly portStr: string | null;
}

function parseHostPort(hostport: string): {
  hostname: string;
  portStr: string | null;
} {
  if (hostport.startsWith("[")) {
    const close = hostport.indexOf("]");
    if (close === -1) return { hostname: "", portStr: null };
    const hostname = hostport.slice(1, close);
    const rest = hostport.slice(close + 1);
    if (rest === "") return { hostname, portStr: null };
    if (rest.startsWith(":")) return { hostname, portStr: rest.slice(1) };
    return { hostname: "", portStr: null };
  }
  const colon = hostport.indexOf(":");
  if (colon === -1) return { hostname: hostport, portStr: null };
  return {
    hostname: hostport.slice(0, colon),
    portStr: hostport.slice(colon + 1),
  };
}

function splitHttpUrl(url: string): ParsedHttpUrl | null {
  const match = URL_HEAD_RE.exec(url);
  if (!match) return null;
  const scheme = match[1]!.toLowerCase();
  const netloc = match[2]!;
  const at = netloc.lastIndexOf("@");
  const hasCredentials = at !== -1;
  const hostport = hasCredentials ? netloc.slice(at + 1) : netloc;
  const { hostname, portStr } = parseHostPort(hostport);
  return { scheme, hostname, hasCredentials, portStr };
}

function parsePortValue(portStr: string | null): number | null {
  if (portStr === null || portStr === "") return null;
  if (!DIGITS_RE.test(portStr)) return Number.NaN;
  const port = Number.parseInt(portStr, 10);
  return port >= 0 && port <= MAX_PORT ? port : Number.NaN;
}

function isIpv6Loopback(address: string): boolean {
  if (address.includes(".")) return false;
  const halves = address.split("::");
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return false;
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];
  for (let i = 0; i < 7; i += 1) {
    if (Number.parseInt(groups[i]!, 16) !== 0) return false;
  }
  return Number.parseInt(groups[7]!, 16) === 1;
}

export function isLocalHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.+$/, "");
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".orb.local")
  ) {
    return true;
  }
  const family = isIP(normalized);
  if (family === 4) return normalized.startsWith("127.");
  if (family === 6) return isIpv6Loopback(normalized);
  return false;
}

export function isIdentifier(value: string): boolean {
  return IDENTIFIER_RE.test(value);
}

export function validatePort(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_PORT
  ) {
    throw new ConfigurationError(
      `${field} must be a TCP port from 1 to ${MAX_PORT}`,
    );
  }
  return value;
}

export function validateNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ConfigurationError(`${field} must be a non-empty string`);
  }
  return value;
}

export function validateArgv(value: unknown, field: string): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((part) => typeof part === "string" && part.length > 0)
  ) {
    throw new ConfigurationError(
      `${field} must be a non-empty list of arguments`,
    );
  }
  return [...value];
}

export function validateHttpUrl(
  value: unknown,
  field: string,
  allowRemote = false,
): string {
  const url = validateNonEmptyString(value, field).replace(/\/+$/, "");
  const parts = splitHttpUrl(url);
  if (
    !parts ||
    (parts.scheme !== "http" && parts.scheme !== "https") ||
    !parts.hostname
  ) {
    throw new ConfigurationError(`${field} must be an http:// or https:// URL`);
  }
  if (parts.hasCredentials) {
    throw new ConfigurationError(
      `${field} must not embed credentials; use clickhouse_user`,
    );
  }
  if (!allowRemote && !isLocalHost(parts.hostname)) {
    throw new ConfigurationError(
      `${field} must point at this machine (loopback, localhost, or a local ` +
        "container name such as OrbStack's *.orb.local), unless " +
        "signoz.allow_remote_clickhouse = true is set",
    );
  }
  return url;
}

export function validateOtlpUrl(value: unknown, field: string): string {
  const url = validateNonEmptyString(value, field).trim();
  const parts = splitHttpUrl(url);
  if (
    !parts ||
    (parts.scheme !== "http" && parts.scheme !== "https") ||
    !parts.hostname
  ) {
    throw new ConfigurationError(`${field} must be an http:// or https:// URL`);
  }
  if (parts.hasCredentials) {
    throw new ConfigurationError(`${field} must not embed credentials`);
  }
  return url;
}

export function validateCollectorUrl(url: string, field: string): string {
  const parts = splitHttpUrl(url);
  const port = parts ? parsePortValue(parts.portStr) : Number.NaN;
  if (port !== null && Number.isNaN(port)) {
    throw new ConfigurationError(`${field} must name a valid port`);
  }
  if (port === OTLP_GRPC_PORT) {
    throw new ConfigurationError(
      `${field} must be the collector's OTLP/HTTP base URL (port ${OTLP_HTTP_PORT}), ` +
        `not its OTLP/gRPC port ${OTLP_GRPC_PORT}: every harness exports over OTLP/HTTP`,
    );
  }
  return url;
}

const ACTIVE_ROOT_KEYS = [
  "signoz",
  "harnesses",
  "labels",
  "machine",
  "dashboard",
] as const;

const IGNORED_RETIRED_ROOT_KEYS = [
  "database",
  "drafting",
  "experimental",
  "hooks",
] as const;

export const ALLOWED_ROOT_KEYS: ReadonlySet<string> = new Set([
  ...ACTIVE_ROOT_KEYS,
  ...IGNORED_RETIRED_ROOT_KEYS,
]);
export const MACHINE_KEYS: ReadonlySet<string> = new Set([
  "role",
  "export_endpoint",
]);
export const DASHBOARD_KEYS: ReadonlySet<string> = new Set(["port"]);
export const LABELS_KEYS: ReadonlySet<string> = new Set([
  "typesafe_key_command",
]);
export const HARNESSES_KEYS: ReadonlySet<string> = new Set(["enabled"]);
export const SIGNOZ_KEYS: ReadonlySet<string> = new Set([
  "clickhouse_url",
  "clickhouse_user",
  "clickhouse_password_env",
  "clickhouse_password_command",
  "otlp_endpoint",
  "allow_remote_clickhouse",
]);

const RETIRED_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  configuration: new Set([
    "scheduler",
    "lifecycle",
    "legacy_project_attribution",
    "sessions",
  ]),
  dashboard: new Set(["clickhouse_url"]),
  labels: new Set(["openrouter_key_command"]),
  signoz: new Set([
    "health_url",
    "otlp_http_endpoint",
    "compose_directory",
    "collector_container",
    "docker_host",
    "clickhouse_container",
    "docker_context",
  ]),
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function retiredPaths(
  data: Readonly<Record<string, unknown>>,
): string[][] {
  const rootRetired = RETIRED_KEYS["configuration"]!;
  const paths: string[][] = Object.keys(data)
    .filter((key) => rootRetired.has(key))
    .map((key) => [key]);
  for (const table of ["dashboard", "labels", "signoz"] as const) {
    const values = data[table];
    const tableRetired = RETIRED_KEYS[table]!;
    if (isRecord(values)) {
      for (const key of Object.keys(values)) {
        if (tableRetired.has(key)) paths.push([table, key]);
      }
    }
  }
  return paths;
}

export function rejectUnknown(
  actualKeys: readonly string[],
  allowed: ReadonlySet<string>,
  location: string,
): void {
  const unknown = actualKeys.filter((key) => !allowed.has(key)).sort();
  if (unknown.length === 0) return;
  const retiredSet = RETIRED_KEYS[location];
  const retired = retiredSet
    ? unknown.filter((key) => retiredSet.has(key))
    : [];
  let message = `unsupported keys in ${location}: ${unknown.join(", ")}`;
  if (retired.length > 0) {
    message += ` (${retired.join(", ")} retired; delete them)`;
  }
  throw new ConfigurationError(message);
}
