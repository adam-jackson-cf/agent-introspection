import {
  collectorEndpoint,
  DEFAULT_OTLP_ENDPOINT,
  isLocalHost,
  otlpLogsEndpoint,
  type AppConfig,
} from "../core/config";
import { check, isPlainRecord, type Check } from "./doctor-harness";
import {
  addressOf,
  doctorCmd,
  EMPTY_LOGS_REQUEST,
  errorName,
  GRPC_PORT,
  noRunReason,
  serviceNameOf,
  type DoctorState,
} from "./doctor-types";
import { onCollectorHost } from "./profiles";

function collectorBase(config: AppConfig): string {
  return (collectorEndpoint(config) ?? DEFAULT_OTLP_ENDPOINT).replace(
    /\/+$/,
    "",
  );
}

async function hostCollectorCheck(
  state: DoctorState,
  base: string,
): Promise<Check> {
  const [host, port] = addressOf(base);
  if (await state.probes.tcpOpen(host, port)) {
    return check(
      "host_collector",
      "pass",
      `the host's collector ${host}:${port} accepts connections`,
    );
  }
  return check(
    "host_collector",
    "fail",
    `nothing accepts connections at the host's collector ${host}:${port} ` +
      "([machine] export_endpoint)",
    "on the host, start SigNoz and publish its collector's OTLP ports beyond loopback " +
      "(the onboarding skill's additional-machines workflow) and let them through its " +
      "firewall; or correct [machine] export_endpoint",
  );
}

async function portCheck(
  state: DoctorState,
  name: string,
  host: string,
  port: number,
): Promise<Check> {
  const grpc = port === GRPC_PORT;
  const label = grpc ? "OTLP/gRPC" : "OTLP/HTTP";
  if (await state.probes.tcpOpen(host, port)) {
    return check(name, "pass", `${label} ${host}:${port} accepts connections`);
  }
  if (grpc) {
    return check(
      name,
      "info",
      `nothing accepts ${label} connections on ${host}:${port}; every harness ` +
        "profile exports over OTLP/HTTP, so only an OTLP/gRPC exporter set by hand " +
        "needs it",
      `only if a harness exports over OTLP/gRPC: publish the collector's port ${port}`,
    );
  }
  return check(
    name,
    "fail",
    `nothing accepts ${label} connections on ${host}:${port}`,
    "start the SigNoz collector, or set [signoz] otlp_endpoint to where it listens",
  );
}

async function hooksEndpointCheck(state: DoctorState): Promise<Check> {
  const endpoint = otlpLogsEndpoint(state.config);
  const [host, port] = addressOf(endpoint);
  const where = `${host}:${port}`;
  if (!(await state.probes.tcpOpen(host, port))) {
    return check(
      "hooks_endpoint",
      "fail",
      `nothing accepts connections at the hooks endpoint (${where})`,
      "start the collector it names, or correct [signoz] otlp_endpoint",
    );
  }
  const base = collectorBase(state.config);
  if (state.config.machine.additional && !onCollectorHost(endpoint, base)) {
    return check(
      "hooks_endpoint",
      "warn",
      `${where} accepts connections but is not the host's collector ` +
        `(${addressOf(base)[0]}): records go to another SigNoz unless both name one machine`,
      "align the collector endpoint with [machine] export_endpoint",
    );
  }
  return check("hooks_endpoint", "pass", `${where} accepts connections`);
}

function liveErrorLabel(error: unknown): string {
  const code =
    error &&
    typeof error === "object" &&
    typeof (error as NodeJS.ErrnoException).code === "string"
      ? (error as NodeJS.ErrnoException).code!
      : "";
  return code || errorName(error);
}

async function liveCheck(state: DoctorState, target: string): Promise<Check> {
  let status: number;
  try {
    status = await state.probes.postJson(target, EMPTY_LOGS_REQUEST);
  } catch (error) {
    const label = liveErrorLabel(error);
    const [host] = addressOf(target);
    const resetHint =
      label === "ECONNRESET" && isLocalHost(host)
        ? "; if the SigNoz OTel collector container is running on Docker/OrbStack, its loopback port forwarder may be wedged — restart signoz-otel-collector"
        : "";
    return check(
      "collector_live",
      "fail",
      `an empty OTLP/HTTP logs request got no answer (${label})`,
      `start the collector, or correct [signoz] otlp_endpoint${resetHint}`,
    );
  }
  if (status >= 200 && status < 300) {
    return check(
      "collector_live",
      "pass",
      `the collector accepted an empty OTLP/HTTP logs request (HTTP ${status})`,
    );
  }
  return check(
    "collector_live",
    "fail",
    `the collector answered HTTP ${status} to an empty OTLP/HTTP logs request`,
    "point [signoz] otlp_endpoint at an OTLP/HTTP endpoint, http://<host>:4318",
  );
}

export async function collectorChecks(state: DoctorState): Promise<Check[]> {
  const base = collectorBase(state.config);
  let checks: Check[];
  if (state.config.machine.additional) {
    checks = [await hostCollectorCheck(state, base)];
  } else {
    const [parsedHost, port] = addressOf(base);
    const host = parsedHost || "127.0.0.1";
    checks = [
      await portCheck(state, "collector_http", host, port),
      await portCheck(state, "collector_grpc", host, GRPC_PORT),
    ];
  }
  checks.push(await hooksEndpointCheck(state));
  if (state.options.live) {
    checks.push(await liveCheck(state, otlpLogsEndpoint(state.config)));
  }
  return checks;
}

function sumCategoryLengths(value: unknown): number {
  if (!isPlainRecord(value)) return 0;
  let total = 0;
  for (const items of Object.values(value)) {
    if (Array.isArray(items)) total += items.length;
  }
  return total;
}

function driftEntryCheck(
  state: DoctorState,
  entry: Readonly<Record<string, unknown>>,
): Check {
  const service = serviceNameOf(entry);
  const status = entry["status"];
  const save = `\`${doctorCmd(state.options, `producers fingerprint --save ${service}`)}\``;
  if (status === "drifted") {
    const added = sumCategoryLengths(entry["added"]);
    const removed = sumCategoryLengths(entry["removed"]);
    return check(
      "drift",
      "warn",
      `${service} gained ${added} and lost ${removed} span, event, or attribute names ` +
        "since its saved fingerprint",
      `see what changed with \`${doctorCmd(state.options, `producers profile ${service}`)}\`, ` +
        `then save a new baseline with ${save}`,
      { service },
    );
  }
  if (status === "invalid_baseline") {
    return check(
      "drift",
      "warn",
      `${service}'s saved fingerprint is unreadable`,
      `save it again with ${save}`,
      { service },
    );
  }
  if (status === "unchanged") {
    return check(
      "drift",
      "pass",
      `${service} matches its saved fingerprint`,
      "",
      {
        service,
      },
    );
  }
  return check(
    "drift",
    "info",
    `${service} has no saved fingerprint`,
    `run ${save}`,
    {
      service,
    },
  );
}

export async function driftChecks(state: DoctorState): Promise<Check[]> {
  if (state.run === null) {
    return [
      check("drift", "info", `not checked: ${noRunReason(state.config)}`),
    ];
  }
  const found = (await state.probes.driftReport(
    state.run,
    state.options.fingerprints ?? null,
    state.enabled,
  )) as Record<string, unknown>;
  const rawServices = Array.isArray(found["services"]) ? found["services"] : [];
  const entries = rawServices.filter(isPlainRecord);
  let checks: Check[];
  if (entries.every((entry) => entry["status"] === "no_baseline")) {
    checks = [
      check(
        "drift",
        "info",
        "no baseline: no fingerprint is saved",
        `run \`${doctorCmd(state.options, "producers fingerprint --save")}\``,
      ),
    ];
  } else {
    checks = entries.map((entry) => driftEntryCheck(state, entry));
  }
  const unregistered = Array.isArray(found["unregistered"])
    ? found["unregistered"]
    : [];
  for (const item of unregistered) {
    const name = serviceNameOf(item);
    checks.push(
      check(
        "drift",
        "warn",
        `${name} sends telemetry but is not a registered harness`,
        `explore it with \`${doctorCmd(state.options, `producers profile ${name}`)}\``,
        { service: name },
      ),
    );
  }
  const unnamed = Number(found["unnamed_rows"] ?? 0);
  if (unnamed > 0) {
    checks.push(
      check(
        "drift_unnamed",
        "info",
        `${unnamed} rows have an empty service.name, so no harness or producer ` +
          "can claim them",
        `find when they arrive with \`${doctorCmd(state.options, "producers discover")}\` (its ` +
          "`(empty)` entry), then set OTEL_SERVICE_NAME on the producer that sends them",
        { unnamed_rows: unnamed },
      ),
    );
  }
  return checks;
}
