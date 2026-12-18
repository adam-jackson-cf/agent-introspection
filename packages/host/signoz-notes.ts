/**
 * SigNoz detection constants, container parsing, and diagnostic notes.
 *
 * Parity port of the pure formatting/parsing helpers in
 * `src/agent_introspection/host/signoz.py`.
 */

import { ConfigurationError, parseConfig } from "../core/config";

export const LOOPBACK = "127.0.0.1";
export const CLICKHOUSE_HTTP_PORT = 8123;
export const PORTS = [4317, 4318, CLICKHOUSE_HTTP_PORT, 8080] as const;
export const INSTALL_SCRIPT =
  ".agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh";

const MARKERS = ["signoz", "clickhouse"] as const;
const CLICKHOUSE_SERVER_IMAGE = "clickhouse-server";

export interface ContainerInfo {
  readonly name: string;
  readonly image: string;
  readonly ports: string[];
}

export interface DockerState {
  readonly cli: boolean;
  readonly context: string | null;
  readonly reachable: boolean;
  readonly runtime?: string;
}

export interface DetectReport {
  readonly docker: DockerState;
  readonly containers: ContainerInfo[];
  readonly ports: Record<string, boolean>;
  readonly clickhouse_url: string;
  readonly clickhouse_ping: boolean;
  readonly otlp_endpoint: string | null;
  readonly otlp_open: boolean | null;
  readonly setup_refusal: string | null;
  readonly signoz_present: boolean;
  readonly notes: string[];
}

export function defaultClickhouseUrl(): string {
  return `http://${LOOPBACK}:${CLICKHOUSE_HTTP_PORT}`;
}

function toContainer(row: Record<string, unknown>): ContainerInfo {
  const rawPorts = String(row["Ports"] ?? "");
  return {
    name: String(row["Names"] ?? ""),
    image: String(row["Image"] ?? ""),
    ports: rawPorts.split(", ").filter((port) => port.length > 0),
  };
}

export function signozContainers(listing: string): ContainerInfo[] {
  const containers: ContainerInfo[] = [];
  for (const line of listing.split(/\r?\n/)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      const container = toContainer(parsed as Record<string, unknown>);
      const label = `${container.name} ${container.image}`.toLowerCase();
      if (MARKERS.some((marker) => label.includes(marker))) {
        containers.push(container);
      }
    }
  }
  return containers;
}

export function setupRefusal(
  clickhouseUrl: string | null | undefined,
  otlpEndpoint: string | null | undefined,
): string | null {
  const signoz: Record<string, unknown> = {};
  if (clickhouseUrl) signoz["clickhouse_url"] = clickhouseUrl;
  if (otlpEndpoint) signoz["otlp_endpoint"] = otlpEndpoint;
  try {
    parseConfig({ signoz });
  } catch (error) {
    if (error instanceof ConfigurationError) return error.message;
    throw error;
  }
  return null;
}

function dockerNotes(docker: DockerState): string[] {
  if (!docker.cli) {
    return ["Docker CLI not found: container checks were skipped."];
  }
  if (!docker.reachable) {
    const context = docker.context ?? "the current context";
    const cliName = docker.runtime ?? "docker";
    const capitalized = cliName.slice(0, 1).toUpperCase() + cliName.slice(1);
    return [
      `The ${capitalized} daemon (${context}) did not answer \`${cliName} ps\`: ` +
        "container checks were skipped.",
    ];
  }
  return [];
}

function clickhouseNotes(
  containers: readonly ContainerInfo[],
  ping: boolean,
  url: string | null,
): string[] {
  if (ping && url) {
    return [
      `ClickHouse answers at ${url}: pass it to \`setup\` as --clickhouse-url.`,
    ];
  }
  if (ping) {
    return [
      `ClickHouse answers on ${defaultClickhouseUrl()}, the default ` +
        "[signoz] clickhouse_url.",
    ];
  }
  if (url) {
    return [
      `ClickHouse does not answer /ping at ${url}: check the URL, and that it is ` +
        "SigNoz's ClickHouse HTTP interface, not its native port.",
    ];
  }
  return containers
    .filter((container) =>
      container.image.toLowerCase().includes(CLICKHOUSE_SERVER_IMAGE),
    )
    .map(
      (container) =>
        `ClickHouse container ${container.name} does not answer on ` +
        `${LOOPBACK}:${CLICKHOUSE_HTTP_PORT}: publish its HTTP port on loopback with the ` +
        "opt-in Compose override in the onboarding skill's " +
        "scripts/signoz/docker-compose.clickhouse-http.yaml, or set [signoz] clickhouse_url " +
        "to a local name your container runtime resolves (such as OrbStack's " +
        `http://${container.name}.orb.local:${CLICKHOUSE_HTTP_PORT}).`,
    );
}

function endpointNotes(
  endpoint: string | null,
  open: boolean | null,
): string[] {
  if (endpoint === null) return [];
  if (open) {
    return [
      `The collector accepts connections at ${endpoint}: pass it to \`setup\` as ` +
        "--otlp-endpoint.",
    ];
  }
  return [
    `Nothing accepts connections at ${endpoint}: check the collector's OTLP/HTTP ` +
      "endpoint (SigNoz's default port is 4318).",
  ];
}

function installNotes(
  present: boolean,
  ports: Readonly<Record<string, boolean>>,
  searched: boolean,
): string[] {
  if (present) {
    const scope = searched
      ? " `ports` covers only SigNoz's default ports on 127.0.0.1, so closed ones there " +
        "are expected for a SigNoz at the addresses given."
      : "";
    return [
      "A SigNoz or ClickHouse is present: connect to it and never reconfigure it " +
        `(\`agent-introspection doctor\` checks it); the guided install refuses.${scope}`,
    ];
  }
  const busy = Object.entries(ports)
    .filter(([, used]) => used)
    .map(([port]) => port);
  if (busy.length > 0) {
    return [
      `Ports in use: ${busy.join(", ")}. A new SigNoz needs ports ` +
        `${Object.keys(ports).join(", ")} free; the guided install refuses.`,
    ];
  }
  const elsewhere = searched
    ? ""
    : " A SigNoz on other ports is not found this way: rerun with --clickhouse-url " +
      "and --otlp-endpoint.";
  return [
    "No SigNoz or ClickHouse found and every SigNoz port is free: the opt-in guided " +
      `install (${INSTALL_SCRIPT}) can run.${elsewhere}`,
  ];
}

export interface DetectNotesInput {
  readonly docker: DockerState;
  readonly containers: readonly ContainerInfo[];
  readonly ping: boolean;
  readonly clickhouseUrl: string | null;
  readonly otlpEndpoint: string | null;
  readonly otlpOpen: boolean | null;
  readonly refusal: string | null;
  readonly present: boolean;
  readonly ports: Readonly<Record<string, boolean>>;
}

export function buildDetectNotes(input: DetectNotesInput): string[] {
  const searched = Boolean(input.clickhouseUrl || input.otlpEndpoint);
  return [
    ...dockerNotes(input.docker),
    ...clickhouseNotes(input.containers, input.ping, input.clickhouseUrl),
    ...endpointNotes(input.otlpEndpoint, input.otlpOpen),
    ...(input.refusal
      ? [`\`setup\` would refuse these addresses: ${input.refusal}`]
      : []),
    ...installNotes(input.present, input.ports, searched),
  ];
}
