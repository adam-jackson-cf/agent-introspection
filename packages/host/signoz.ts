/**
 * Read-only local SigNoz / ClickHouse detection via Docker/Podman, TCP port
 * probes, and ClickHouse `/ping`.
 *
 * Parity port of `src/agent_introspection/host/signoz.py`.
 */

import { spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { locateBinary } from "./profiles-cli";
import {
  CLICKHOUSE_HTTP_PORT,
  INSTALL_SCRIPT,
  LOOPBACK,
  PORTS,
  buildDetectNotes,
  defaultClickhouseUrl,
  setupRefusal,
  signozContainers,
  type ContainerInfo,
  type DetectReport,
  type DockerState,
} from "./signoz-notes";

export {
  CLICKHOUSE_HTTP_PORT,
  INSTALL_SCRIPT,
  LOOPBACK,
  PORTS,
  defaultClickhouseUrl,
  setupRefusal,
  signozContainers,
  type ContainerInfo,
  type DetectReport,
  type DockerState,
};

const DOCKER_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 500;
const PING_TIMEOUT_MS = 2_000;
const PING_MAX_BYTES = 64;

export interface DockerCommandResult {
  readonly returncode: number;
  readonly stdout: string;
  readonly stderr?: string;
}

export type BinaryLocator = (name: string) => string | null;
export type DockerRunner = (command: readonly string[]) => DockerCommandResult;
export type Connector = (
  host: string,
  port: number,
) => Promise<boolean> | boolean;
export type LocalOpener = (
  url: string,
) => Promise<string | Uint8Array> | string | Uint8Array;

export interface DetectAccess {
  readonly locate: BinaryLocator;
  readonly runDocker: DockerRunner;
  readonly connect: Connector;
  readonly openLocal: LocalOpener;
}

function defaultRunDocker(command: readonly string[]): DockerCommandResult {
  const [binary, ...args] = command;
  if (!binary) return { returncode: 1, stdout: "" };
  const completed = spawnSync(binary, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: DOCKER_TIMEOUT_MS,
  });
  if (completed.error) throw completed.error;
  return {
    returncode: completed.status ?? 1,
    stdout: completed.stdout ?? "",
    stderr: completed.stderr ?? "",
  };
}

function defaultConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function defaultOpenLocal(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      { method: "GET", timeout: PING_TIMEOUT_MS },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          if (total < PING_MAX_BYTES) {
            chunks.push(chunk.subarray(0, PING_MAX_BYTES - total));
            total += chunk.length;
          }
        });
        res.on("end", () => {
          resolve(Buffer.concat(chunks).toString("utf8"));
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("request timeout"));
    });
    req.on("error", reject);
    req.end();
  });
}

export const SYSTEM_DETECT: DetectAccess = Object.freeze({
  locate: locateBinary,
  runDocker: defaultRunDocker,
  connect: defaultConnect,
  openLocal: defaultOpenLocal,
});

export function createDetectAccess(
  overrides: Partial<DetectAccess> = {},
): DetectAccess {
  return Object.freeze({ ...SYSTEM_DETECT, ...overrides });
}

function dockerOutput(
  access: DetectAccess,
  docker: string,
  ...args: string[]
): string | null {
  try {
    const completed = access.runDocker([docker, ...args]);
    return completed.returncode === 0 ? completed.stdout : null;
  } catch {
    return null;
  }
}

export async function portOpen(
  port: number,
  host: string = LOOPBACK,
  access: DetectAccess = SYSTEM_DETECT,
): Promise<boolean> {
  try {
    return Boolean(await access.connect(host, port));
  } catch {
    return false;
  }
}

export async function clickhouseAnswers(
  url?: string | null,
  access: DetectAccess = SYSTEM_DETECT,
): Promise<boolean> {
  const base = (url || defaultClickhouseUrl()).replace(/\/+$/, "");
  try {
    const body = await access.openLocal(`${base}/ping`);
    const text =
      typeof body === "string"
        ? body.slice(0, PING_MAX_BYTES)
        : Buffer.from(body.subarray(0, PING_MAX_BYTES)).toString("utf8");
    return text.trim() === "Ok.";
  } catch {
    return false;
  }
}

export async function endpointOpen(
  url: string,
  access: DetectAccess = SYSTEM_DETECT,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url.includes("://") ? url : `http://${url}`);
  } catch {
    return false;
  }
  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "") || LOOPBACK;
  return portOpen(port, host, access);
}

function dockerState(
  access: DetectAccess,
): readonly [DockerState, ContainerInfo[]] {
  let docker = access.locate("docker");
  let runtime = "docker";
  if (docker === null) {
    docker = access.locate("podman");
    runtime = "podman";
  }
  if (docker === null) {
    return [{ cli: false, context: null, reachable: false }, []];
  }
  const context =
    runtime === "docker"
      ? (dockerOutput(access, docker, "context", "show") ?? "").trim() || null
      : "podman";
  const listing = dockerOutput(access, docker, "ps", "--format", "{{json .}}");
  const state: DockerState = {
    cli: true,
    context,
    reachable: listing !== null,
    ...(runtime !== "docker" ? { runtime } : {}),
  };
  return [state, signozContainers(listing ?? "")];
}

export async function detect(
  clickhouseUrl?: string | null,
  otlpEndpoint?: string | null,
  access: DetectAccess = SYSTEM_DETECT,
): Promise<DetectReport> {
  const chUrl = clickhouseUrl ?? null;
  const otlp = otlpEndpoint ?? null;
  const [docker, containers] = dockerState(access);
  const ports: Record<string, boolean> = {};
  for (const port of PORTS) {
    ports[String(port)] = await portOpen(port, LOOPBACK, access);
  }
  const ping = chUrl
    ? await clickhouseAnswers(chUrl, access)
    : Boolean(ports[String(CLICKHOUSE_HTTP_PORT)]) &&
      (await clickhouseAnswers(null, access));
  const otlpOpen = otlp ? await endpointOpen(otlp, access) : null;
  const refusal = setupRefusal(chUrl, otlp);
  const present = containers.length > 0 || ping;
  return {
    docker,
    containers,
    ports,
    clickhouse_url: chUrl || defaultClickhouseUrl(),
    clickhouse_ping: ping,
    otlp_endpoint: otlp,
    otlp_open: otlpOpen,
    setup_refusal: refusal,
    signoz_present: present,
    notes: buildDetectNotes({
      docker,
      containers,
      ping,
      clickhouseUrl: chUrl,
      otlpEndpoint: otlp,
      otlpOpen,
      refusal,
      present,
      ports,
    }),
  };
}
