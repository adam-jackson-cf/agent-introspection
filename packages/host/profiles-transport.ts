/**
 * OTLP transport equivalence and collector host matching for harness profiles.
 */

import { OTLP_GRPC_PORT, OTLP_HTTP_PORT, isLocalHost } from "../core/config";
import {
  TEMPLATE_RE,
  isRecord,
  type Profile,
  type Setting,
  type SettingValue,
} from "./profiles-paths";

export const OTLP_PORTS: Readonly<Record<string, number>> = {
  http: OTLP_HTTP_PORT,
  grpc: OTLP_GRPC_PORT,
};

export const OTLP_PROTOCOLS: Readonly<Record<string, string>> = {
  "http/protobuf": "http",
  "http/json": "http",
  grpc: "grpc",
};

const EXPORTER_TRANSPORTS: Readonly<Record<string, string>> = {
  "otlp-http": "http",
  "otlp-grpc": "grpc",
};
const EXPORTER_HTTP_PROTOCOLS = new Set(["binary", "json"]);
const TRANSPORT_TEMPLATES = new Set(["otlp_endpoint", "otlp_protocol"]);
const ENDPOINT_TOKEN = "{otlp_endpoint}";
const PROTOCOL_TOKEN = "{otlp_protocol}";
const EXPLICIT_PORT_RE =
  /^https?:\/\/(?:[^@/?#]*@)?(?:\[[^\]]+\]|[^:/?#]+):([^/?#]*)/i;
const DIGITS_RE = /^\d+$/;

interface UrlParts {
  readonly scheme: string;
  readonly hostname: string;
  readonly port: number | null;
  readonly path: string;
}

function collectPlaceholders(value: SettingValue, out: Set<string>): void {
  if (isRecord(value)) {
    for (const item of Object.values(value)) collectPlaceholders(item, out);
    return;
  }
  if (typeof value !== "string") return;
  for (const match of value.matchAll(TEMPLATE_RE)) out.add(match[1]!);
}

function parseUrlParts(raw: unknown): UrlParts | null {
  if (typeof raw !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const portMatch = EXPLICIT_PORT_RE.exec(raw);
  let port: number | null = null;
  if (portMatch !== null) {
    const portStr = portMatch[1] ?? "";
    if (!DIGITS_RE.test(portStr)) return null;
    const num = Number.parseInt(portStr, 10);
    if (num < 0 || num > 65_535) return null;
    port = num;
  }
  return { scheme, hostname, port, path: parsed.pathname };
}

function urlPort(url: unknown): number | null {
  const parts = parseUrlParts(url);
  if (parts === null) return null;
  if (parts.scheme !== "http" && parts.scheme !== "https") return null;
  return parts.hostname ? parts.port : null;
}

export function onCollectorHost(url: string, collector: string): boolean {
  const host = parseUrlParts(url)?.hostname ?? "";
  const collectorHost = parseUrlParts(collector)?.hostname ?? "";
  if (isLocalHost(collectorHost)) return isLocalHost(host);
  return host === collectorHost;
}

function collectorPort(
  transport: string,
  context: Readonly<Record<string, string>>,
): number {
  const configured =
    transport === "http" ? urlPort(context["otlp_endpoint"]) : null;
  return configured ?? OTLP_PORTS[transport]!;
}

function reaches(
  url: unknown,
  transport: string,
  path: string,
  context: Readonly<Record<string, string>>,
): boolean {
  const port = urlPort(url);
  const endpoint = context["otlp_endpoint"] ?? "";
  if (port === null || !onCollectorHost(url as string, endpoint)) return false;
  if (port !== collectorPort(transport, context)) return false;
  const actual = (parseUrlParts(url)?.path ?? "").replace(/\/+$/, "");
  const wanted = transport === "http" ? path.replace(/\/+$/, "") : "";
  return actual === wanted;
}

function renderedEndpointPath(rendered: SettingValue): string {
  if (!isRecord(rendered)) return "";
  const first = Object.values(rendered)[0];
  const endpoint = isRecord(first) ? first["endpoint"] : undefined;
  return typeof endpoint === "string"
    ? (parseUrlParts(endpoint)?.path ?? "")
    : "";
}

function isProtocolAccepted(
  transport: string,
  options: Readonly<Record<string, unknown>>,
): boolean {
  if (transport === "grpc") return true;
  return (
    typeof options["protocol"] === "string" &&
    EXPORTER_HTTP_PROTOCOLS.has(options["protocol"])
  );
}

function exporterTransport(
  rendered: SettingValue,
  value: unknown,
  context: Readonly<Record<string, string>>,
): string | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length !== 1) return null;
  const [kind, options] = entries[0]!;
  const transport = EXPORTER_TRANSPORTS[kind];
  if (transport === undefined || !isRecord(options)) return null;
  const path = renderedEndpointPath(rendered);
  const ok =
    isProtocolAccepted(transport, options) &&
    reaches(options["endpoint"], transport, path, context);
  return ok ? transport : null;
}

function findSibling(
  profile: Profile,
  setting: Setting,
  predicate: (value: SettingValue) => boolean,
): Setting | null {
  return (
    profile.settings.find(
      (item) => item.file === setting.file && predicate(item.value),
    ) ?? null
  );
}

function resolveEndpointTransport(
  endpoint: Setting,
  protocol: Setting | null,
  current: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
  path: string,
): string | null {
  const currentProto = protocol !== null ? current[protocol.key] : undefined;
  const acceptAny = protocol === null || protocol.value === PROTOCOL_TOKEN;
  const accepted =
    typeof currentProto === "string" &&
    (acceptAny
      ? Object.hasOwn(OTLP_PROTOCOLS, currentProto)
      : currentProto === protocol.value);
  const chosen = accepted
    ? currentProto
    : protocol !== null
      ? String(protocol.render(context))
      : (context["otlp_protocol"] ?? "");
  const transport = OTLP_PROTOCOLS[chosen];
  return transport !== undefined &&
    reaches(current[endpoint.key], transport, path, context)
    ? transport
    : null;
}

function isProtocolSettingValue(val: SettingValue): boolean {
  return (
    val === PROTOCOL_TOKEN ||
    (typeof val === "string" && Object.hasOwn(OTLP_PROTOCOLS, val))
  );
}

function resolveProtocolTransport(
  endpoint: Setting,
  protocol: Setting | null,
  current: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
  endpointValue: string,
): string | null {
  const currentProto = protocol !== null ? current[protocol.key] : undefined;
  const transport =
    typeof currentProto === "string" ? OTLP_PROTOCOLS[currentProto] : undefined;
  if (transport === undefined) return null;
  const path = parseUrlParts(endpointValue)?.path ?? "";
  const ok =
    reaches(current[endpoint.key], transport, path, context) ||
    reaches(endpointValue, transport, path, context);
  return ok ? transport : null;
}

function variableTransport(
  profile: Profile,
  setting: Setting,
  current: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
): string | null {
  const isEndpoint =
    typeof setting.value === "string" && setting.value.includes(ENDPOINT_TOKEN);
  const endpoint = isEndpoint
    ? setting
    : findSibling(
        profile,
        setting,
        (val) => typeof val === "string" && val.includes(ENDPOINT_TOKEN),
      );
  if (endpoint === null) return null;
  const protocol = findSibling(profile, setting, isProtocolSettingValue);
  const endpointValue = String(endpoint.render(context));
  if (isEndpoint) {
    const path = parseUrlParts(endpointValue)?.path ?? "";
    return resolveEndpointTransport(endpoint, protocol, current, context, path);
  }
  return resolveProtocolTransport(
    endpoint,
    protocol,
    current,
    context,
    endpointValue,
  );
}

export function equivalentTransport(
  profile: Profile,
  setting: Setting,
  current: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, string>>,
): string | null {
  if (setting.group !== "export") return null;
  const names = new Set<string>();
  collectPlaceholders(setting.value, names);
  if (!Array.from(names).some((n) => TRANSPORT_TEMPLATES.has(n))) return null;
  if (isRecord(setting.value)) {
    return exporterTransport(
      setting.render(context),
      current[setting.key],
      context,
    );
  }
  return variableTransport(profile, setting, current, context);
}
