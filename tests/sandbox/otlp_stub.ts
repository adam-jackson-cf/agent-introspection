import { writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const INSERT_SQL =
  "INSERT INTO signoz_logs.distributed_logs_v2 FORMAT JSONEachRow";

type AttrScalar = string | number | boolean;

interface OtlpAnyValue {
  readonly stringValue?: string;
  readonly boolValue?: boolean;
  readonly doubleValue?: number;
  readonly intValue?: string | number;
  readonly [key: string]: unknown;
}

interface OtlpKeyValue {
  readonly key: string;
  readonly value?: OtlpAnyValue;
}

interface OtlpLogRecord {
  readonly timeUnixNano?: string | number;
  readonly observedTimeUnixNano?: string | number;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly severityText?: string;
  readonly body?: OtlpAnyValue;
  readonly attributes?: readonly OtlpKeyValue[];
}

interface OtlpScopeLogs {
  readonly logRecords?: readonly OtlpLogRecord[];
}

interface OtlpResource {
  readonly attributes?: readonly OtlpKeyValue[];
}

interface OtlpResourceLogs {
  readonly resource?: OtlpResource;
  readonly scopeLogs?: readonly OtlpScopeLogs[];
}

export interface OtlpLogsPayload {
  readonly resourceLogs?: readonly OtlpResourceLogs[];
}

interface TypedAttributes {
  readonly string: Record<string, string>;
  readonly number: Record<string, number>;
  readonly bool: Record<string, boolean>;
}

export interface LogRow {
  readonly timestamp: string;
  readonly observed_timestamp: string;
  readonly id: string;
  readonly trace_id: string;
  readonly span_id: string;
  readonly severity_text: string;
  readonly body: string;
  readonly attributes_string: Record<string, string>;
  readonly attributes_number: Record<string, number>;
  readonly attributes_bool: Record<string, boolean>;
  readonly resources_string: Record<string, string>;
  readonly resource: Record<string, string | number>;
}

function extractValue(value: OtlpAnyValue | undefined): AttrScalar {
  if (!value) return "{}";
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.boolValue === "boolean") return value.boolValue;
  if (typeof value.doubleValue === "number") return value.doubleValue;
  if (value.intValue !== undefined) return Number(value.intValue);
  return JSON.stringify(value);
}

function extractAttributes(
  items: readonly OtlpKeyValue[] | undefined,
): TypedAttributes {
  const stringAttrs: Record<string, string> = {};
  const numberAttrs: Record<string, number> = {};
  const boolAttrs: Record<string, boolean> = {};
  for (const item of items ?? []) {
    const val = extractValue(item.value);
    if (typeof val === "boolean") {
      boolAttrs[item.key] = val;
    } else if (typeof val === "number") {
      numberAttrs[item.key] = val;
    } else {
      stringAttrs[item.key] = val;
    }
  }
  return { string: stringAttrs, number: numberAttrs, bool: boolAttrs };
}

function parseUint64(raw: string | number | undefined): bigint {
  if (raw === undefined || raw === "") return 0n;
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

function collectRecords(
  body: OtlpLogsPayload,
): readonly { resource: OtlpResource; record: OtlpLogRecord }[] {
  const out: { resource: OtlpResource; record: OtlpLogRecord }[] = [];
  for (const resourceLogs of body.resourceLogs ?? []) {
    const resource = resourceLogs.resource ?? {};
    for (const scope of resourceLogs.scopeLogs ?? []) {
      for (const record of scope.logRecords ?? []) {
        out.push({ resource, record });
      }
    }
  }
  return out;
}

export function extractRows(body: OtlpLogsPayload): LogRow[] {
  const found: LogRow[] = [];
  for (const { resource: resourcePart, record } of collectRecords(body)) {
    const resource = extractAttributes(resourcePart.attributes);
    const attributes = extractAttributes(record.attributes);
    const stamp = parseUint64(
      record.timeUnixNano ?? record.observedTimeUnixNano,
    );
    const observed =
      record.observedTimeUnixNano !== undefined
        ? parseUint64(record.observedTimeUnixNano)
        : stamp;
    found.push({
      timestamp: stamp.toString(),
      observed_timestamp: observed.toString(),
      id: `${stamp}-${found.length}`,
      trace_id: record.traceId ?? "",
      span_id: record.spanId ?? "",
      severity_text: record.severityText ?? "",
      body: String(extractValue(record.body)),
      attributes_string: attributes.string,
      attributes_number: attributes.number,
      attributes_bool: attributes.bool,
      resources_string: resource.string,
      resource: { ...resource.string, ...resource.number },
    });
  }
  return found;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", rejectBody);
  });
}

function sortedJson(counts: Readonly<Record<string, number>>): string {
  const ordered: Record<string, number> = {};
  for (const key of Object.keys(counts).toSorted()) {
    ordered[key] = counts[key]!;
  }
  return JSON.stringify(ordered);
}

async function forwardLogs(
  clickhouse: string,
  payload: Buffer,
  contentEncoding: string | undefined,
): Promise<number> {
  const decoded =
    contentEncoding?.toLowerCase() === "gzip" ? gunzipSync(payload) : payload;
  const text = decoded.length > 0 ? decoded.toString("utf8") : "{}";
  const parsed = JSON.parse(text) as OtlpLogsPayload;
  const lines = extractRows(parsed)
    .map((row) => JSON.stringify(row))
    .join("\n");
  if (!lines) return 200;
  const url = `${clickhouse}/?query=${encodeURIComponent(INSERT_SQL)}`;
  try {
    const response = await fetch(url, {
      method: "POST",
      body: lines,
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? 200 : 503;
  } catch {
    return 503;
  }
}

function writeJsonResponse(res: ServerResponse, status: number): void {
  const answer = Buffer.from("{}", "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": String(answer.length),
  });
  res.end(answer);
}

export function startOtlpStub(
  port: number,
  clickhouseUrl: string,
  stateDir: string,
): Server {
  const clickhouse = clickhouseUrl.replace(/\/+$/, "");
  const counts: Record<string, number> = {};

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== "POST") {
        writeJsonResponse(res, 405);
        return;
      }
      const path = req.url ?? "/";
      const payload = await readBody(req);
      counts[path] = (counts[path] ?? 0) + 1;
      let status = 200;
      if (path === "/v1/logs") {
        const encoding = req.headers["content-encoding"];
        status = await forwardLogs(
          clickhouse,
          payload,
          Array.isArray(encoding) ? encoding[0] : encoding,
        );
      }
      writeFileSync(
        join(stateDir, "collector.json"),
        sortedJson(counts),
        "utf8",
      );
      writeJsonResponse(res, status);
    })().catch(() => {
      writeJsonResponse(res, 500);
    });
  });

  server.listen(port, "127.0.0.1");
  return server;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const [portArg, clickhouseArg, stateArg] = process.argv.slice(2);
  if (!portArg || !clickhouseArg || !stateArg) {
    console.error("Usage: otlp_stub.ts <port> <clickhouse-url> <state-dir>");
    process.exit(2);
  }
  const port = Number.parseInt(portArg, 10);
  if (!Number.isFinite(port)) {
    console.error(`Invalid port: ${portArg}`);
    process.exit(2);
  }
  startOtlpStub(port, clickhouseArg, stateArg);
}
