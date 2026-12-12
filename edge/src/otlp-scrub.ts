/**
 * Deterministic edge scrubber for native OTLP logs and traces (both JSON and
 * Protobuf representations).
 *
 * Inspects `codex.tool_result` (and any tool/prompt/error log or span),
 * computes safe metadata (`x.arguments_hash`, `x.targets`, `x.command_preview`,
 * `x.failure_signature`, `x.exposure_kinds`, `x.exposure_snippet`, etc.),
 * and unconditionally deletes raw `arguments`, `output`, `content`, `body`,
 * prompts (when `!promptExport`), and credential attributes before bytes leave
 * the developer laptop.
 */

import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../../ingest/src/command-shape";
import {
  decodeExportLogsRequest,
  decodeExportMetricsRequest,
  decodeExportTracesRequest,
  encodeExportLogsRequest,
  encodeExportMetricsRequest,
  encodeExportTracesRequest,
  hasProtobufPartialRejections,
  type ProtoAnyValue,
  type ProtoKeyValue,
  type ProtoLogRecord,
  type ProtoMetric,
  type ProtoResource,
  type ProtoSpan,
} from "./otlp-proto";

export { hasProtobufPartialRejections };
import {
  buildExposureSnippet,
  detectExposureKinds,
  redactCoreSecrets,
  redactHomePaths,
} from "./redact-core";
import {
  argumentsHash,
  extractTargets,
  normalizedFailureLine,
  scrubCommandPreview,
  SIGNATURE_CHARS,
  signatureHash,
} from "./redact-edge";

const ALWAYS_STRIPPED_KEYS = new Set([
  "arguments",
  "output",
  "content",
  "body",
  "response",
  "text",
  "message",
  "messages",
  "input",
  "request_body",
  "response_body",
  "user.email",
  "user.account_id",
  "user.account_uuid",
  "user.id",
  "organization.id",
  "sessionFile",
  "rolloutPath",
  "extensionPath",
  "error",
  "errorMessage",
  "err",
  "email",
  "gen_ai.tool.description",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "url.full",
  "http.request.header.authorization",
  "db.connection_string",
  "exception.stacktrace",
  "access",
  "refresh",
  "access_token",
  "refresh_token",
  "id_token",
  "authorization",
  "api_key",
  "secret",
  "password",
]);

const PROMPT_KEYS = new Set([
  "prompt",
  "prompt_text",
  "user_prompt",
  "agy.prompt",
  "agy.subagent.role",
  "gen_ai.prompt",
  "gen_ai.input.messages",
  "gen_ai.content.prompt",
  "llm.prompts",
  "input.value",
]);

const ALWAYS_STRIPPED_GENAI_KEYS = new Set([
  "gen_ai.completion",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.content.completion",
  "llm.completions",
  "output.value",
]);

const GEN_AI_PROMPT_INDEXED_RE = /^gen_ai\.prompt\.\d+(?:\..+)?$/i;
const GEN_AI_COMPLETION_INDEXED_RE = /^gen_ai\.completion\.\d+(?:\..+)?$/i;

function isPromptKey(key: string): boolean {
  return PROMPT_KEYS.has(key) || GEN_AI_PROMPT_INDEXED_RE.test(key);
}

const SECRET_KEY_SEGMENTS = new Set([
  "secret",
  "password",
  "passwd",
  "passphrase",
  "credential",
  "credentials",
  "authorization",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "clientsecret",
  "privatekey",
  "cookie",
  "setcookie",
  "bearer",
  "jwt",
]);

const SECRET_KEY_PREFIXES = new Set([
  "api",
  "private",
  "signing",
  "access",
  "secret",
  "encryption",
  "session",
  "client",
]);

const SAFE_TOKEN_METRIC_SEGMENTS = new Set([
  "count",
  "usage",
  "limit",
  "budget",
  "rate",
  "window",
  "size",
  "cost",
  "price",
]);

function splitKeySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isCredentialKey(key: string): boolean {
  const segs = splitKeySegments(key);
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i]!;
    if (SECRET_KEY_SEGMENTS.has(seg)) return true;
    if (seg === "key" && i > 0 && SECRET_KEY_PREFIXES.has(segs[i - 1]!)) {
      return true;
    }
  }
  if (segs.includes("token")) {
    return !segs.some((s) => SAFE_TOKEN_METRIC_SEGMENTS.has(s));
  }
  return false;
}

const EXIT_CODE_RE = /Process exited with code (-?\d+)/;
const EXIT_CODE_HEAD_RE = /^Exit code: (-?\d+)/m;
const CMD_FALLBACK_RE = /["']?cmd["']?\s*:\s*["'`]([^"'`]+)/;

export interface OtlpScrubOptions {
  hostId: string;
  promptExport: boolean;
  directEnrich?: boolean;
}

export interface ScrubStats {
  recordsProcessed: number;
  fieldsStripped: number;
  exposuresTagged: number;
}

function isStrippedKey(key: string, promptExport: boolean): boolean {
  if (ALWAYS_STRIPPED_KEYS.has(key)) return true;
  if (
    ALWAYS_STRIPPED_GENAI_KEYS.has(key) ||
    GEN_AI_COMPLETION_INDEXED_RE.test(key)
  ) {
    return true;
  }
  if (!promptExport && isPromptKey(key)) return true;
  if (key.endsWith(".tool.call.intent")) return true;
  return isCredentialKey(key);
}

function anyToString(val: ProtoAnyValue | undefined): string {
  if (!val) return "";
  if (typeof val.stringValue === "string") return val.stringValue;
  if (typeof val.intValue === "string") return val.intValue;
  if (typeof val.doubleValue === "number") return String(val.doubleValue);
  if (typeof val.boolValue === "boolean")
    return val.boolValue ? "true" : "false";
  return "";
}

function getAttr(attrs: ProtoKeyValue[], key: string): string {
  for (const kv of attrs) {
    if (kv.key === key) return anyToString(kv.value);
  }
  return "";
}

function upsertAttr(
  attrs: ProtoKeyValue[],
  key: string,
  value: ProtoAnyValue,
): void {
  for (const kv of attrs) {
    if (kv.key === key) {
      kv.value = value;
      return;
    }
  }
  attrs.push({ key, value });
}

function ensureHostResource(
  resource: ProtoResource | undefined,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): ProtoResource {
  const res: ProtoResource = resource ?? { attributes: [], unknown: [] };
  res.attributes = scrubAttributes(res.attributes, options.promptExport, stats);
  if (options.hostId && !getAttr(res.attributes, "host.name")) {
    res.attributes.push({
      key: "host.name",
      value: { stringValue: options.hostId },
    });
  }
  return res;
}

function parseJsonObj(raw: string): Record<string, unknown> | null {
  if (!raw || (!raw.trim().startsWith("{") && !raw.trim().startsWith("["))) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractCommandFromCodexArgs(
  rawArgs: string,
  parsed: Record<string, unknown> | null,
): string {
  if (parsed) {
    for (const key of ["cmd", "command"]) {
      const val = parsed[key];
      if (typeof val === "string" && val) return val;
      if (Array.isArray(val) && val.every((v) => typeof v === "string")) {
        return val.join(" ");
      }
    }
  }
  const match = CMD_FALLBACK_RE.exec(rawArgs);
  return match?.[1] ?? "";
}

function extractExitCode(output: string): number | null {
  const m1 = EXIT_CODE_RE.exec(output);
  if (m1?.[1]) return Number(m1[1]);
  const m2 = EXIT_CODE_HEAD_RE.exec(output);
  if (m2?.[1]) return Number(m2[1]);
  return null;
}

function attachCodexFailureAttrs(
  attrs: ProtoKeyValue[],
  rawOutput: string,
  exitCode: number | null,
): void {
  const failed =
    getAttr(attrs, "success") === "false" ||
    (exitCode !== null && exitCode !== 0);
  if (!failed) return;
  const norm = normalizedFailureLine(rawOutput);
  const sig = norm.slice(0, SIGNATURE_CHARS);
  if (!sig) return;
  upsertAttr(attrs, "x.failure_signature", { stringValue: sig });
  upsertAttr(attrs, "x.failure_signature_hash", {
    stringValue: signatureHash(norm),
  });
}

function deriveCodexToolAttrs(
  attrs: ProtoKeyValue[],
  rawArgs: string,
  rawOutput: string,
): void {
  const parsed = parseJsonObj(rawArgs);
  const cmd = extractCommandFromCodexArgs(rawArgs, parsed);
  const workdir =
    parsed && typeof parsed["workdir"] === "string"
      ? redactHomePaths(parsed["workdir"])
      : "";
  const targets = extractTargets(parsed ?? {}, rawArgs, cmd, 20);
  const exitCode = extractExitCode(rawOutput);

  upsertAttr(attrs, "x.arguments_hash", {
    stringValue: argumentsHash(rawArgs),
  });
  upsertAttr(attrs, "x.arguments_length", {
    doubleValue: Buffer.byteLength(rawArgs, "utf8"),
  });
  upsertAttr(attrs, "x.output_length", {
    doubleValue: Buffer.byteLength(rawOutput, "utf8"),
  });
  upsertAttr(attrs, "x.output_truncated", {
    doubleValue: rawOutput.length >= 2086 ? 1 : 0,
  });
  if (workdir) upsertAttr(attrs, "x.workdir", { stringValue: workdir });
  if (targets.length > 0) {
    upsertAttr(attrs, "x.targets", { stringValue: JSON.stringify(targets) });
  }
  if (cmd) {
    const shape = commandShape(cmd);
    upsertAttr(attrs, "x.command_head", { stringValue: shape.head });
    upsertAttr(attrs, "x.command_sub", { stringValue: shape.sub });
    upsertAttr(attrs, "x.segments", { doubleValue: shape.segments });
    upsertAttr(attrs, "x.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
    upsertAttr(attrs, "x.gate_run", { doubleValue: shape.gate_run });
    upsertAttr(attrs, "x.gate_bypass", {
      stringValue: String(detectGateBypass(cmd, shape.head)),
    });
    upsertAttr(attrs, "x.command_preview", {
      stringValue: scrubCommandPreview(cmd),
    });
  }
  if (exitCode !== null) {
    upsertAttr(attrs, "x.exit_code", { doubleValue: exitCode });
  }
  attachCodexFailureAttrs(attrs, rawOutput, exitCode);
}

function resolveExposureSurface(
  eventName: string,
  rawFields: { prompt: string; args: string; output: string; error: string },
): string {
  if (rawFields.prompt.trim()) return "prompt";
  if (eventName === "codex.tool_result") {
    if (detectExposureKinds(rawFields.args).length > 0) return "tool_arguments";
    if (rawFields.output) return "tool_output";
  }
  return rawFields.error.trim() ? "error_output" : "otel_attr";
}

function tagLogExposures(
  attrs: ProtoKeyValue[],
  eventName: string,
  rawFields: { prompt: string; args: string; output: string; error: string },
): boolean {
  const combined = [
    rawFields.prompt,
    rawFields.args,
    rawFields.output,
    rawFields.error,
  ]
    .filter(Boolean)
    .join("\n");
  const hasCredAttr = attrs.some((kv) => isCredentialKey(kv.key));
  const kinds = detectExposureKinds(combined);
  if (hasCredAttr && !kinds.includes("cred_attr")) kinds.push("cred_attr");
  if (kinds.length === 0) return false;

  upsertAttr(attrs, "x.exposure_kinds", { stringValue: JSON.stringify(kinds) });
  upsertAttr(attrs, "x.exposure_surface", {
    stringValue: resolveExposureSurface(eventName, rawFields),
  });
  const snippet = buildExposureSnippet(combined);
  if (snippet) {
    upsertAttr(attrs, "x.exposure_snippet", { stringValue: snippet });
  }
  return true;
}

function scrubStringValue(key: string, value: string): string {
  if (key === "agent_name") return value;
  const cleaned = redactHomePaths(redactCoreSecrets(value, true));
  if (key === "error.message") return cleaned.slice(0, 120);
  return cleaned;
}

function scrubBytesValue(
  key: string,
  val: ProtoAnyValue,
  stats: ScrubStats,
): ProtoAnyValue {
  if (val.bytesValue === undefined) return val;
  const isBuf = Buffer.isBuffer(val.bytesValue);
  const rawBuf = isBuf
    ? val.bytesValue
    : Buffer.from(String(val.bytesValue), "base64");
  const decoded = rawBuf.toString("utf8");
  const cleaned = scrubStringValue(key, decoded);
  if (cleaned === decoded) return val;
  stats.fieldsStripped += 1;
  const scrubbedBuf = Buffer.from(cleaned, "utf8");
  return {
    ...val,
    bytesValue: (isBuf
      ? scrubbedBuf
      : scrubbedBuf.toString("base64")) as unknown as Buffer,
  };
}

function scrubAnyValue(
  key: string,
  val: ProtoAnyValue,
  promptExport: boolean,
  stats: ScrubStats,
): ProtoAnyValue {
  if (val.stringValue !== undefined) {
    return { ...val, stringValue: scrubStringValue(key, val.stringValue) };
  }
  if (Array.isArray(val.arrayValue?.values)) {
    return {
      ...val,
      arrayValue: {
        values: val.arrayValue.values.map((item) =>
          scrubAnyValue(key, item, promptExport, stats),
        ),
      },
    };
  }
  if (Array.isArray(val.kvlistValue?.values)) {
    return {
      ...val,
      kvlistValue: {
        values: scrubAttributes(val.kvlistValue.values, promptExport, stats),
      },
    };
  }
  return scrubBytesValue(key, val, stats);
}

function scrubAttributes(
  attrs: ProtoKeyValue[],
  promptExport: boolean,
  stats: ScrubStats,
): ProtoKeyValue[] {
  const kept: ProtoKeyValue[] = [];
  for (const kv of attrs) {
    if (isStrippedKey(kv.key, promptExport)) {
      stats.fieldsStripped += 1;
      continue;
    }
    if (kv.value !== undefined) {
      kv.value = scrubAnyValue(kv.key, kv.value, promptExport, stats);
    }
    kept.push(kv);
  }
  return kept;
}

const HOOK_ALLOWED_TOP_KEYS = new Set([
  "schema",
  "event_id",
  "producer",
  "session_id",
  "event_type",
  "occurred_at",
  "attrs",
  "cli_version",
]);

const HOOK_UNREDACTED_HASH_KEYS = new Set([
  "arguments_hash",
  "error_signature_hash",
  "prompt_hash",
  "tool_use_id",
  "prompt_id",
  "agent_id",
]);

const HOOK_STRIPPED_ATTR_KEYS = new Set([
  ...ALWAYS_STRIPPED_KEYS,
  "tool_input",
  "tool_response",
  "file_text",
  "old_string",
  "new_string",
]);

function isHookAttrStripped(
  key: string,
  promptExport: boolean,
  stripCommandPreview: boolean,
): boolean {
  if (stripCommandPreview && key === "command_preview") return true;
  if (HOOK_STRIPPED_ATTR_KEYS.has(key)) return true;
  return isStrippedKey(key, promptExport);
}

function sanitizeHookValue(
  key: string,
  val: unknown,
  promptExport: boolean,
  stripCommandPreview: boolean,
): unknown {
  if (typeof val === "string") {
    if (HOOK_UNREDACTED_HASH_KEYS.has(key)) return val;
    return redactHomePaths(redactCoreSecrets(val, true));
  }
  if (Array.isArray(val)) {
    return val.map((item) =>
      sanitizeHookValue(key, item, promptExport, stripCommandPreview),
    );
  }
  if (val && typeof val === "object") {
    return sanitizeHookAttrsMap(
      val as Record<string, unknown>,
      promptExport,
      stripCommandPreview,
    );
  }
  return val;
}

function sanitizeHookAttrsMap(
  attrs: Record<string, unknown>,
  promptExport: boolean,
  stripCommandPreview: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (isHookAttrStripped(k, promptExport, stripCommandPreview)) continue;
    out[k] = sanitizeHookValue(k, v, promptExport, stripCommandPreview);
  }
  return out;
}

export function sanitizeHookEnvelope(
  record: Record<string, unknown>,
  options: { promptExport: boolean; stripCommandPreview?: boolean },
): Record<string, unknown> {
  const stripPreview = options.stripCommandPreview ?? true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (HOOK_ALLOWED_TOP_KEYS.has(k) && k !== "attrs") out[k] = v;
  }
  const rawAttrs =
    record["attrs"] &&
    typeof record["attrs"] === "object" &&
    !Array.isArray(record["attrs"])
      ? (record["attrs"] as Record<string, unknown>)
      : {};
  out["attrs"] = sanitizeHookAttrsMap(
    rawAttrs,
    options.promptExport,
    stripPreview,
  );
  return out;
}

function scrubHookEventLogBody(
  record: ProtoLogRecord,
  promptExport: boolean,
  stats: ScrubStats,
): void {
  const raw = record.body?.stringValue;
  if (typeof raw !== "string") {
    throw new Error("hook_event log body must be a JSON string");
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("hook_event log body must be a JSON object");
  }
  const sanitized = sanitizeHookEnvelope(parsed as Record<string, unknown>, {
    promptExport,
    stripCommandPreview: true,
  });
  const encoded = JSON.stringify(sanitized);
  if (encoded !== raw) stats.fieldsStripped += 1;
  record.body = { stringValue: encoded };
}

const PAYLOAD_BODY_EVENTS = new Set([
  "tool_result",
  "tool_call",
  "api_request_body",
  "api_response_body",
  "assistant_response",
  "assistant_message",
  "model_response",
  "completion",
  "response",
  "request_body",
  "response_body",
]);

function isToolResultBodyEvent(eventName: string): boolean {
  const lower = eventName.toLowerCase();
  const lastDot = lower.lastIndexOf(".");
  const baseName = lastDot >= 0 ? lower.slice(lastDot + 1) : lower;
  return PAYLOAD_BODY_EVENTS.has(baseName) || lower.endsWith("_body");
}

function scrubLogBody(
  record: ProtoLogRecord,
  eventName: string,
  promptExport: boolean,
  stats: ScrubStats,
): void {
  if (record.body === undefined) return;
  const isPromptEvent =
    eventName.includes("user_prompt") || eventName === "prompt";
  if (isToolResultBodyEvent(eventName) || (!promptExport && isPromptEvent)) {
    record.body = { stringValue: eventName || "redacted" };
    stats.fieldsStripped += 1;
    return;
  }
  if (eventName === "agent_introspection.hook_event") {
    scrubHookEventLogBody(record, promptExport, stats);
    return;
  }
  record.body = scrubAnyValue("body", record.body, promptExport, stats);
}

function parseStringArrayJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function applyDirectCodexEnrichment(record: ProtoLogRecord): void {
  const preview = getAttr(record.attributes, "x.command_preview");
  const hasPrecomputed = Boolean(getAttr(record.attributes, "x.command_head"));
  if (preview && !hasPrecomputed) {
    const shape = commandShape(preview);
    upsertAttr(record.attributes, "x.command_head", {
      stringValue: shape.head,
    });
    upsertAttr(record.attributes, "x.command_sub", { stringValue: shape.sub });
    upsertAttr(record.attributes, "x.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
    upsertAttr(record.attributes, "x.gate_bypass", {
      stringValue: String(detectGateBypass(preview, shape.head)),
    });
    upsertAttr(record.attributes, "x.gate_run", {
      doubleValue: shape.gate_run,
    });
    upsertAttr(record.attributes, "x.segments", {
      doubleValue: shape.segments,
    });
  }
  if (getAttr(record.attributes, "x.exposure_kinds")) {
    const rawSeg = Number(getAttr(record.attributes, "x.segments"));
    const tier = classifyExposureTier({
      targets: parseStringArrayJson(getAttr(record.attributes, "x.targets")),
      snippet: getAttr(record.attributes, "x.exposure_snippet"),
      commandHead: getAttr(record.attributes, "x.command_head"),
      commandSub: getAttr(record.attributes, "x.command_sub"),
      ...(Number.isFinite(rawSeg) && rawSeg > 0
        ? { segmentCount: rawSeg }
        : {}),
    });
    upsertAttr(record.attributes, "x.exposure_tier", { stringValue: tier });
  }
  record.attributes = record.attributes.filter(
    (kv) => kv.key !== "x.command_preview",
  );
}

const API_ERROR_CLASSIFIERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/rate.*limit/i, "rate_limit"],
  [/overloaded|529/i, "overloaded"],
  [/timeout|timed out/i, "timeout"],
  [/unauthorized|401/i, "auth_error"],
  [/forbidden|403/i, "permission_error"],
  [/connection|econn/i, "connection_error"],
];

function classifySafeApiError(rawError: string, statusCode: string): string {
  if (/^\d{3}$/.test(statusCode)) return `http_${statusCode}`;
  if (!rawError) return "";
  const match = API_ERROR_CLASSIFIERS.find(([pattern]) =>
    pattern.test(rawError),
  );
  return match ? match[1] : "api_error";
}

function attachApiErrorClass(
  attrs: ProtoKeyValue[],
  eventName: string,
  rawError: string,
): void {
  const lower = eventName.toLowerCase();
  if (
    !lower.includes("api_error") &&
    !lower.includes("api_retries_exhausted")
  ) {
    return;
  }
  if (getAttr(attrs, "error.type") || getAttr(attrs, "error_type")) return;
  const cls = classifySafeApiError(rawError, getAttr(attrs, "status_code"));
  if (cls) upsertAttr(attrs, "x.error_class", { stringValue: cls });
}

function collectRawPrompt(record: ProtoLogRecord, eventName: string): string {
  const parts = [
    getAttr(record.attributes, "prompt"),
    getAttr(record.attributes, "prompt_text"),
    getAttr(record.attributes, "user_prompt"),
    getAttr(record.attributes, "agy.prompt"),
  ];
  if (eventName === "agy.user_prompt" && record.body?.stringValue) {
    parts.push(record.body.stringValue);
  }
  return parts.filter(Boolean).join(" ");
}

function scrubLogRecord(
  record: ProtoLogRecord,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  stats.recordsProcessed += 1;
  const eventName =
    getAttr(record.attributes, "event.name") || record.eventName || "";
  const rawArgs = getAttr(record.attributes, "arguments");
  const rawOutput = getAttr(record.attributes, "output");
  const rawPrompt = collectRawPrompt(record, eventName);
  const rawError = [
    getAttr(record.attributes, "error"),
    getAttr(record.attributes, "errorMessage"),
    getAttr(record.attributes, "error.message"),
  ]
    .filter(Boolean)
    .join(" ");

  if (eventName === "codex.tool_result" && (rawArgs || rawOutput)) {
    deriveCodexToolAttrs(record.attributes, rawArgs, rawOutput);
  }
  attachApiErrorClass(record.attributes, eventName, rawError);
  if (
    tagLogExposures(record.attributes, eventName, {
      prompt: rawPrompt,
      args: rawArgs,
      output: rawOutput,
      error: rawError,
    })
  ) {
    stats.exposuresTagged += 1;
  }
  if (options.directEnrich && eventName === "codex.tool_result") {
    applyDirectCodexEnrichment(record);
  }

  record.attributes = scrubAttributes(
    record.attributes,
    options.promptExport,
    stats,
  );
  scrubLogBody(record, eventName, options.promptExport, stats);
}

const SPAN_PREVIEW_KEYS = new Set([
  "x.command_preview",
  "agy.command.preview",
  "command_preview",
]);

function scrubSpanStatus(span: ProtoSpan): void {
  if (span.status?.message === undefined) return;
  const norm = normalizedFailureLine(span.status.message);
  span.status.message = norm
    ? norm.slice(0, SIGNATURE_CHARS)
    : redactHomePaths(redactCoreSecrets(span.status.message, true)).slice(
        0,
        SIGNATURE_CHARS,
      );
}

const SPAN_ERROR_KEYS = new Set([
  "error",
  "error.message",
  "errorMessage",
  "agy.error.signature",
  "exception.message",
  "exception.stacktrace",
]);

function scanAttrsForSpanExposure(
  attrs: ProtoKeyValue[],
  parts: string[],
  errorParts?: string[],
): boolean {
  let hasCredAttr = false;
  for (const kv of attrs) {
    if (kv.key.startsWith("x.exposure_")) continue;
    if (isCredentialKey(kv.key)) hasCredAttr = true;
    const text = anyToString(kv.value);
    if (!text) continue;
    parts.push(text);
    if (errorParts && SPAN_ERROR_KEYS.has(kv.key)) errorParts.push(text);
  }
  return hasCredAttr;
}

function collectSpanExposureText(span: ProtoSpan): {
  combined: string;
  errorText: string;
  hasCredAttr: boolean;
} {
  const parts: string[] = [];
  const errorParts: string[] = [];
  if (span.status?.message) {
    parts.push(span.status.message);
    errorParts.push(span.status.message);
  }
  let hasCredAttr = scanAttrsForSpanExposure(
    span.attributes,
    parts,
    errorParts,
  );
  for (const ev of span.events ?? []) {
    if (scanAttrsForSpanExposure(ev.attributes, parts)) hasCredAttr = true;
  }
  return {
    combined: parts.join("\n"),
    errorText: errorParts.join("\n"),
    hasCredAttr,
  };
}

function attachSpanExposureTier(attrs: ProtoKeyValue[], snippet: string): void {
  const rawSeg = Number(
    getAttr(attrs, "x.segments") || getAttr(attrs, "agy.command.segments"),
  );
  const tier = classifyExposureTier({
    targets: parseStringArrayJson(
      getAttr(attrs, "x.targets") ||
        getAttr(attrs, "agy.targets") ||
        getAttr(attrs, "agy.tool.targets"),
    ),
    snippet,
    commandHead:
      getAttr(attrs, "x.command_head") || getAttr(attrs, "agy.command.head"),
    commandSub:
      getAttr(attrs, "x.command_sub") || getAttr(attrs, "agy.command.sub"),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
  upsertAttr(attrs, "x.exposure_tier", { stringValue: tier });
}

function tagSpanExposures(
  span: ProtoSpan,
  directEnrich: boolean,
  stats: ScrubStats,
): void {
  if (getAttr(span.attributes, "x.exposure_kinds")) return;
  const { combined, errorText, hasCredAttr } = collectSpanExposureText(span);
  const kinds = detectExposureKinds(combined);
  if (hasCredAttr && !kinds.includes("cred_attr")) kinds.push("cred_attr");
  if (kinds.length === 0) return;

  const errorMatched =
    Boolean(errorText) && detectExposureKinds(errorText).length > 0;
  upsertAttr(span.attributes, "x.exposure_kinds", {
    stringValue: JSON.stringify(kinds),
  });
  upsertAttr(span.attributes, "x.exposure_surface", {
    stringValue: errorMatched ? "error_output" : "otel_attr",
  });
  const snippet = buildExposureSnippet(combined);
  if (snippet) {
    upsertAttr(span.attributes, "x.exposure_snippet", { stringValue: snippet });
  }
  if (directEnrich) attachSpanExposureTier(span.attributes, snippet);
  stats.exposuresTagged += 1;
}

function scrubSpan(
  span: ProtoSpan,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  stats.recordsProcessed += 1;
  tagSpanExposures(span, Boolean(options.directEnrich), stats);
  if (span.name !== undefined) {
    span.name = redactHomePaths(redactCoreSecrets(span.name, false));
  }
  scrubSpanStatus(span);
  span.attributes = scrubAttributes(
    span.attributes,
    options.promptExport,
    stats,
  );
  if (options.directEnrich) {
    span.attributes = span.attributes.filter(
      (kv) => !SPAN_PREVIEW_KEYS.has(kv.key),
    );
  }
  for (const ev of span.events ?? []) {
    if (ev.name !== undefined) {
      ev.name = redactHomePaths(redactCoreSecrets(ev.name, true));
    }
    ev.attributes = scrubAttributes(ev.attributes, options.promptExport, stats);
  }
  for (const link of span.links ?? []) {
    link.attributes = scrubAttributes(
      link.attributes,
      options.promptExport,
      stats,
    );
  }
}

export function scrubOtlpLogsProtobuf(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const req = decodeExportLogsRequest(payload);
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rl of req.resourceLogs) {
    rl.resource = ensureHostResource(rl.resource, options, stats);
    for (const sl of rl.scopeLogs) {
      if (sl.scope) {
        sl.scope.attributes = scrubAttributes(
          sl.scope.attributes,
          options.promptExport,
          stats,
        );
      }
      for (const lr of sl.logRecords) {
        scrubLogRecord(lr, options, stats);
      }
    }
  }
  return { body: encodeExportLogsRequest(req), stats };
}

export function scrubOtlpTracesProtobuf(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const req = decodeExportTracesRequest(payload);
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rs of req.resourceSpans) {
    rs.resource = ensureHostResource(rs.resource, options, stats);
    for (const ss of rs.scopeSpans) {
      if (ss.scope) {
        ss.scope.attributes = scrubAttributes(
          ss.scope.attributes,
          options.promptExport,
          stats,
        );
      }
      for (const sp of ss.spans) {
        scrubSpan(sp, options, stats);
      }
    }
  }
  return { body: encodeExportTracesRequest(req), stats };
}

function jsonAttrsToProto(raw: unknown): ProtoKeyValue[] {
  if (!Array.isArray(raw)) return [];
  const out: ProtoKeyValue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj["key"] === "string" ? obj["key"] : "";
    const val = obj["value"] as ProtoAnyValue | undefined;
    out.push(val ? { key, value: { ...val } } : { key });
  }
  return out;
}

function ensureJsonHost(
  resource: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  const attrs = scrubAttributes(
    jsonAttrsToProto(resource["attributes"]),
    options.promptExport,
    stats,
  );
  if (options.hostId && !getAttr(attrs, "host.name")) {
    attrs.push({ key: "host.name", value: { stringValue: options.hostId } });
  }
  resource["attributes"] = attrs;
}

function asObjectList(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? (value.filter(
        (x) => x !== null && typeof x === "object" && !Array.isArray(x),
      ) as Array<Record<string, unknown>>)
    : [];
}

function getOrCreateResource(
  parent: Record<string, unknown>,
): Record<string, unknown> {
  const existing = parent["resource"];
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    return existing as Record<string, unknown>;
  }
  const created: Record<string, unknown> = { attributes: [] };
  parent["resource"] = created;
  return created;
}

function scrubJsonLogItem(
  lr: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  const protoRec: ProtoLogRecord = {
    attributes: jsonAttrsToProto(lr["attributes"]),
    unknown: [],
  };
  if (lr["body"] && typeof lr["body"] === "object") {
    protoRec.body = { ...(lr["body"] as ProtoAnyValue) };
  }
  if (typeof lr["eventName"] === "string") protoRec.eventName = lr["eventName"];
  scrubLogRecord(protoRec, options, stats);
  lr["attributes"] = protoRec.attributes;
  if (protoRec.body) lr["body"] = protoRec.body;
}

export function scrubOtlpLogsJson(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const doc = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("OTLP logs JSON must be an object");
  }
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rl of asObjectList(doc["resourceLogs"])) {
    ensureJsonHost(getOrCreateResource(rl), options, stats);
    for (const sl of asObjectList(rl["scopeLogs"])) {
      scrubJsonScopeAttrs(sl, options, stats);
      for (const lr of asObjectList(sl["logRecords"])) {
        scrubJsonLogItem(lr, options, stats);
      }
    }
  }
  return { body: Buffer.from(JSON.stringify(doc), "utf8"), stats };
}

function writeBackJsonSpanEvents(
  rawEvents: Array<Record<string, unknown>>,
  scrubbedEvents: ProtoSpan["events"],
): void {
  for (let i = 0; i < rawEvents.length; i += 1) {
    const scrubbedEv = scrubbedEvents?.[i];
    if (!scrubbedEv) continue;
    rawEvents[i]!["attributes"] = scrubbedEv.attributes;
    if (scrubbedEv.name !== undefined) rawEvents[i]!["name"] = scrubbedEv.name;
  }
}

function writeBackJsonSpanLinks(
  rawLinks: Array<Record<string, unknown>>,
  scrubbedLinks: ProtoSpan["links"],
): void {
  for (let i = 0; i < rawLinks.length; i += 1) {
    const scrubbedLink = scrubbedLinks?.[i];
    if (!scrubbedLink) continue;
    rawLinks[i]!["attributes"] = scrubbedLink.attributes;
  }
}

function scrubJsonSpanItem(
  sp: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  const rawEvents = asObjectList(sp["events"]);
  const rawLinks = asObjectList(sp["links"]);
  const protoSpan: ProtoSpan = {
    attributes: jsonAttrsToProto(sp["attributes"]),
    events: rawEvents.map((ev) => ({
      ...(typeof ev["name"] === "string" ? { name: ev["name"] } : {}),
      attributes: jsonAttrsToProto(ev["attributes"]),
      unknown: [],
    })),
    links: rawLinks.map((link) => ({
      attributes: jsonAttrsToProto(link["attributes"]),
      unknown: [],
    })),
    unknown: [],
  };
  if (typeof sp["name"] === "string") protoSpan.name = sp["name"];
  const st = sp["status"];
  if (st && typeof st === "object") {
    const stObj = st as Record<string, unknown>;
    protoSpan.status = {
      unknown: [],
      ...(typeof stObj["message"] === "string"
        ? { message: stObj["message"] }
        : {}),
    };
  }
  scrubSpan(protoSpan, options, stats);
  sp["attributes"] = protoSpan.attributes;
  if (protoSpan.name !== undefined) sp["name"] = protoSpan.name;
  if (protoSpan.status?.message !== undefined && st && typeof st === "object") {
    (st as Record<string, unknown>)["message"] = protoSpan.status.message;
  }
  writeBackJsonSpanEvents(rawEvents, protoSpan.events);
  writeBackJsonSpanLinks(rawLinks, protoSpan.links);
}

export function scrubOtlpTracesJson(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const doc = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("OTLP traces JSON must be an object");
  }
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rs of asObjectList(doc["resourceSpans"])) {
    ensureJsonHost(getOrCreateResource(rs), options, stats);
    for (const ss of asObjectList(rs["scopeSpans"])) {
      scrubJsonScopeAttrs(ss, options, stats);
      for (const sp of asObjectList(ss["spans"])) {
        scrubJsonSpanItem(sp, options, stats);
      }
    }
  }
  return { body: Buffer.from(JSON.stringify(doc), "utf8"), stats };
}

function scrubProtoMetric(
  metric: ProtoMetric,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  stats.recordsProcessed += 1;
  if (metric.description !== undefined) {
    metric.description = redactHomePaths(
      redactCoreSecrets(metric.description, true),
    );
  }
  metric.metadata = scrubAttributes(
    metric.metadata,
    options.promptExport,
    stats,
  );
  for (const dp of metric.data?.dataPoints ?? []) {
    dp.attributes = scrubAttributes(dp.attributes, options.promptExport, stats);
    for (const ex of dp.exemplars) {
      ex.filteredAttributes = scrubAttributes(
        ex.filteredAttributes,
        options.promptExport,
        stats,
      );
    }
  }
}

export function scrubOtlpMetricsProtobuf(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const req = decodeExportMetricsRequest(payload);
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rm of req.resourceMetrics) {
    rm.resource = ensureHostResource(rm.resource, options, stats);
    for (const sm of rm.scopeMetrics) {
      if (sm.scope) {
        sm.scope.attributes = scrubAttributes(
          sm.scope.attributes,
          options.promptExport,
          stats,
        );
      }
      for (const metric of sm.metrics) {
        scrubProtoMetric(metric, options, stats);
      }
    }
  }
  return { body: encodeExportMetricsRequest(req), stats };
}

const JSON_METRIC_CONTAINERS = [
  "gauge",
  "sum",
  "histogram",
  "exponentialHistogram",
  "summary",
] as const;

function scrubJsonDataPoint(
  dp: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  if (Array.isArray(dp["attributes"])) {
    dp["attributes"] = scrubAttributes(
      jsonAttrsToProto(dp["attributes"]),
      options.promptExport,
      stats,
    );
  }
  for (const ex of asObjectList(dp["exemplars"])) {
    if (Array.isArray(ex["filteredAttributes"])) {
      ex["filteredAttributes"] = scrubAttributes(
        jsonAttrsToProto(ex["filteredAttributes"]),
        options.promptExport,
        stats,
      );
    }
  }
}

function scrubJsonMetricItem(
  metric: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  stats.recordsProcessed += 1;
  if (typeof metric["description"] === "string") {
    metric["description"] = redactHomePaths(
      redactCoreSecrets(metric["description"], true),
    );
  }
  if (Array.isArray(metric["metadata"])) {
    metric["metadata"] = scrubAttributes(
      jsonAttrsToProto(metric["metadata"]),
      options.promptExport,
      stats,
    );
  }
  for (const field of JSON_METRIC_CONTAINERS) {
    const container = metric[field];
    if (!container || typeof container !== "object") continue;
    const points = asObjectList(
      (container as Record<string, unknown>)["dataPoints"],
    );
    for (const dp of points) scrubJsonDataPoint(dp, options, stats);
  }
}

function scrubJsonScopeAttrs(
  sm: Record<string, unknown>,
  options: OtlpScrubOptions,
  stats: ScrubStats,
): void {
  const scope = sm["scope"];
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return;
  const sObj = scope as Record<string, unknown>;
  if (Array.isArray(sObj["attributes"])) {
    sObj["attributes"] = scrubAttributes(
      jsonAttrsToProto(sObj["attributes"]),
      options.promptExport,
      stats,
    );
  }
}

export function scrubOtlpMetricsJson(
  payload: Buffer,
  options: OtlpScrubOptions,
): { body: Buffer; stats: ScrubStats } {
  const doc = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("OTLP metrics JSON must be an object");
  }
  const stats: ScrubStats = {
    recordsProcessed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
  };
  for (const rm of asObjectList(doc["resourceMetrics"])) {
    ensureJsonHost(getOrCreateResource(rm), options, stats);
    for (const sm of asObjectList(rm["scopeMetrics"])) {
      scrubJsonScopeAttrs(sm, options, stats);
      for (const metric of asObjectList(sm["metrics"])) {
        scrubJsonMetricItem(metric, options, stats);
      }
    }
  }
  return { body: Buffer.from(JSON.stringify(doc), "utf8"), stats };
}
