/**
 * Antigravity CLI (`agy`) host hook & transcript capture.
 *
 * Ports all `agy-otel` hook handlers (`SessionStart`, `PreInvocation`,
 * `PostInvocation`, `PreToolUse`, `PostToolUse`, `Stop`), `statusline`,
 * `transcript.jsonl` `PLANNER_RESPONSE` extraction, `conversation_summaries.db`
 * parent linking, AND adds `exposure_kinds`/`exposure_surface`/`exposure_snippet`
 * tagging on `agy` tool arguments, errors, and prompts.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TELEMETRY_VERSION, type RelayConfig } from "../../protocol/config";
import { redactCoreSecrets, redactHomePaths } from "../../protocol/redact";
import {
  argumentsHash,
  canonicalArguments,
  commandTextFromArgs,
  detectArgumentExposures,
  detectTextExposures,
  extractFullCommandMeta,
  extractTargets,
  normalizedFailureLine,
  scrubCommandPreview,
  SIGNATURE_CHARS,
  signatureHash,
} from "../../protocol/metadata";
import { atomicWriteFile, writeSpoolItem } from "../spool";
import {
  lookupParentConversationDetailed,
  readNewPlannerSteps,
  resolvePlannerStepTimings,
} from "./agy-transcript";

export { lookupParentConversationDetailed };

const SERVICE_NAME = "antigravity-cli";
const SPAN_KIND_INTERNAL = 1;
const SPAN_KIND_CLIENT = 3;
const STATUS_OK = 1;
const STATUS_ERROR = 2;
const SEVERITY_INFO = 9;
const SEVERITY_ERROR = 17;
const STATE_TTL_MS = 7 * 86_400 * 1000;
const VERSION_CACHE_TTL_MS = 3600 * 1000;
const CONV_LOCK_STALE_MS = 10_000;

const EFFORT_VALUES = new Set(["low", "medium", "high", "xhigh", "max"]);
const EFFORT_SUFFIX_RE = /(?:[-_\s(]+)(low|medium|high|xhigh|max)(?:[)\s]*)$/i;

export function agyPassiveStdout(eventName: string): string {
  if (eventName === "Stop") return '{"decision":""}\n';
  if (eventName === "PreToolUse") return "";
  return "{}\n";
}

function strOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function intOf(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : fallback;
}

export function normalizeEffort(value: string): string {
  const cleaned = value.trim().toLowerCase();
  if (EFFORT_VALUES.has(cleaned)) return cleaned;
  const match = EFFORT_SUFFIX_RE.exec(cleaned);
  return match?.[1]?.toLowerCase() ?? "";
}

function resolveEffort(
  state: Record<string, unknown>,
  ...candidates: string[]
): string {
  const sl = strOf(state["statusline_effort"]);
  if (sl) return sl;
  for (const candidate of candidates) {
    const eff = normalizeEffort(candidate);
    if (eff) return eff;
  }
  return "";
}

function newHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function safeConvFilename(conversationId: string): string {
  const cleaned = conversationId.replace(/[^A-Za-z0-9_-]/g, "_");
  return (cleaned || "unknown").slice(0, 128);
}

function agyStateRoot(config: RelayConfig): string {
  return join(config.stateDir, "agy-state");
}

function convStatePath(config: RelayConfig, conversationId: string): string {
  return join(
    agyStateRoot(config),
    "conversations",
    `${safeConvFilename(conversationId)}.json`,
  );
}

function acquireConvLock(
  config: RelayConfig,
  name: string,
): (() => void) | null {
  const lockDir = join(agyStateRoot(config), "locks");
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const lockPath = join(lockDir, `${safeConvFilename(name)}.lock`);
  const deadline = Date.now() + 250;

  while (Date.now() < deadline) {
    try {
      const fd = openSync(
        lockPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        writeFileSync(fd, `${process.pid}\n`, "utf8");
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore unlock race
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return null;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > CONV_LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      // Bounded tiny spin wait (non-blocking fail-open after 250ms)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  return null;
}

function loadConversation(
  config: RelayConfig,
  conversationId: string,
): Record<string, unknown> {
  if (!conversationId) return {};
  const path = convStatePath(config, conversationId);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function saveConversation(
  config: RelayConfig,
  conversationId: string,
  state: Record<string, unknown>,
): void {
  if (!conversationId) return;
  state["updated_epoch"] = Date.now() / 1000;
  try {
    atomicWriteFile(
      convStatePath(config, conversationId),
      `${JSON.stringify(state)}\n`,
    );
  } catch {
    // fail-open
  }
}

function pruneStaleConversations(config: RelayConfig): void {
  const dir = join(agyStateRoot(config), "conversations");
  if (!existsSync(dir)) return;
  const cutoff = Date.now() - STATE_TTL_MS;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const full = join(dir, name);
      try {
        if (statSync(full).mtimeMs < cutoff) unlinkSync(full);
      } catch {
        // ignore race
      }
    }
  } catch {
    // ignore
  }
}

function cachedAgyVersion(config: RelayConfig): string {
  const cachePath = join(agyStateRoot(config), "agy-version.json");
  const now = Date.now();
  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        typeof cached["version"] === "string" &&
        typeof cached["checked_at_ms"] === "number" &&
        now - cached["checked_at_ms"] < VERSION_CACHE_TTL_MS
      ) {
        return cached["version"];
      }
    } catch {
      // refresh
    }
  }
  let version = "unknown";
  try {
    const out = execFileSync("agy", ["--version"], {
      encoding: "utf8",
      timeout: 800,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.trim().split(/\r?\n/)[0]?.slice(0, 64);
    if (line) version = line;
  } catch {
    // agy may not be on PATH in tests or isolated environments
  }
  try {
    atomicWriteFile(
      cachePath,
      `${JSON.stringify({ version, checked_at_ms: now })}\n`,
    );
  } catch {
    // ignore
  }
  return version;
}

function otlpValue(value: unknown): Record<string, unknown> {
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(otlpValue) } };
  }
  return { stringValue: String(value) };
}

function otlpAttributes(
  attrs: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    result.push({ key, value: otlpValue(value) });
  }
  return result;
}

function buildAgyResource(
  config: RelayConfig,
  serviceVersion: string,
): Record<string, unknown> {
  return {
    attributes: otlpAttributes({
      "service.name": SERVICE_NAME,
      "service.version": serviceVersion,
      "host.name": config.hostId,
      "telemetry.sdk.name": "agent-introspection.relay",
      "telemetry.sdk.version": TELEMETRY_VERSION,
    }),
  };
}

function makeSpan(params: {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startNs: bigint;
  endNs: bigint;
  attributes: Record<string, unknown>;
  kind?: number;
  isError?: boolean;
  errorMessage?: string;
}): Record<string, unknown> {
  const safeEnd =
    params.endNs >= params.startNs ? params.endNs : params.startNs;
  const span: Record<string, unknown> = {
    traceId: params.traceId,
    spanId: params.spanId,
    name: params.name,
    kind: params.kind ?? SPAN_KIND_INTERNAL,
    startTimeUnixNano: params.startNs.toString(),
    endTimeUnixNano: safeEnd.toString(),
    attributes: otlpAttributes(params.attributes),
    status: params.isError
      ? {
          code: STATUS_ERROR,
          message: (params.errorMessage ?? "").slice(0, 80),
        }
      : { code: STATUS_OK },
  };
  if (params.parentSpanId) span["parentSpanId"] = params.parentSpanId;
  return span;
}

function makeLogRecord(params: {
  eventName: string;
  timeNs: bigint;
  attributes: Record<string, unknown>;
  traceId?: string;
  spanId?: string;
  isError?: boolean;
}): Record<string, unknown> {
  const merged = { "event.name": params.eventName, ...params.attributes };
  const record: Record<string, unknown> = {
    timeUnixNano: params.timeNs.toString(),
    observedTimeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
    severityNumber: params.isError ? SEVERITY_ERROR : SEVERITY_INFO,
    severityText: params.isError ? "ERROR" : "INFO",
    body: { stringValue: params.eventName },
    attributes: otlpAttributes(merged),
  };
  if (params.traceId) record["traceId"] = params.traceId;
  if (params.spanId) record["spanId"] = params.spanId;
  return record;
}

interface ActiveTurn {
  trace_id: string;
  root_span_id: string;
  start_ns: string;
  model_name: string;
  invocation_count: number;
  tool_count: number;
  last_invocation_start_ns: string;
  last_invocation_end_ns?: string;
  prompt_logged: boolean;
}

function ensureTurn(
  state: Record<string, unknown>,
  nowNs: bigint,
  modelName: string,
): ActiveTurn {
  const existing = state["active_turn"];
  if (
    existing &&
    typeof existing === "object" &&
    !Array.isArray(existing) &&
    typeof (existing as Record<string, unknown>)["trace_id"] === "string" &&
    typeof (existing as Record<string, unknown>)["root_span_id"] === "string"
  ) {
    return existing as ActiveTurn;
  }
  const turn: ActiveTurn = {
    trace_id: newHex(16),
    root_span_id: newHex(8),
    start_ns: nowNs.toString(),
    model_name: modelName,
    invocation_count: 0,
    tool_count: 0,
    last_invocation_start_ns: nowNs.toString(),
    prompt_logged: false,
  };
  state["active_turn"] = turn;
  return turn;
}

function toBigInt(value: unknown, fallback: bigint): bigint {
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  return fallback;
}

interface StepBaseContext {
  state: Record<string, unknown>;
  conversationId: string;
  parentConvId: string;
  modelName: string;
  spansOut: Array<Record<string, unknown>>;
  logsOut: Array<Record<string, unknown>>;
}

function emitPlannerStep(
  params: StepBaseContext & {
    turn: ActiveTurn;
    step: ReturnType<typeof readNewPlannerSteps>["steps"][number];
    startNs: bigint;
    endNs: bigint;
  },
): void {
  const { step, startNs, endNs } = params;
  const spanId = newHex(8);
  const upper = step.status.toUpperCase();
  const isError =
    upper === "ERROR" || upper === "FAILED" || upper === "CANCELED";
  const reqModel =
    params.modelName ||
    params.turn.model_name ||
    strOf(params.state["statusline_model"]);
  const attrs: Record<string, unknown> = {
    "gen_ai.operation.name": "chat",
    "gen_ai.system": "google_antigravity",
    "gen_ai.provider.name": "google_antigravity",
    "gen_ai.conversation.id": params.conversationId,
    "gen_ai.request.model": reqModel || step.model,
    "gen_ai.response.model": step.model,
    "gen_ai.usage.input_tokens": step.inputTokens + step.cacheReadTokens,
    "gen_ai.usage.output_tokens": step.outputTokens,
    "gen_ai.usage.cache_read.input_tokens": step.cacheReadTokens,
    "agy.usage.uncached_input_tokens": step.inputTokens,
    "agy.request.reasoning.effort": resolveEffort(
      params.state,
      step.model,
      reqModel,
    ),
    "agy.step_index": step.stepIndex,
    "agy.step_status": step.status,
    "agy.has_thinking": step.hasThinking,
    "agy.tool_call_count": step.toolCallCount,
  };
  if (params.parentConvId) {
    attrs["agy.parent_conversation_id"] = params.parentConvId;
  }
  params.spansOut.push(
    makeSpan({
      traceId: params.turn.trace_id,
      spanId,
      parentSpanId: params.turn.root_span_id,
      name: "chat",
      startNs,
      endNs,
      attributes: attrs,
      kind: SPAN_KIND_CLIENT,
      isError,
      errorMessage: isError ? step.status : "",
    }),
  );
  params.logsOut.push(
    makeLogRecord({
      eventName: "agy.model_response",
      timeNs: endNs,
      traceId: params.turn.trace_id,
      spanId,
      attributes: attrs,
      isError,
    }),
  );
}

function drainTranscriptSteps(
  params: StepBaseContext & {
    turn: ActiveTurn;
    transcriptPath: string;
    nowNs: bigint;
  },
): number {
  if (!params.transcriptPath) return 0;
  const offset = intOf(params.state["transcript_offset"], 0);
  const rawSeen = params.state["seen_planner_steps"];
  const seen = new Set<number>(
    Array.isArray(rawSeen)
      ? rawSeen.filter((s): s is number => typeof s === "number")
      : [],
  );
  const { steps, newOffset } = readNewPlannerSteps(
    params.transcriptPath,
    offset,
    seen,
    params.nowNs,
  );
  params.state["transcript_offset"] = newOffset;
  params.state["seen_planner_steps"] = Array.from(seen)
    .sort((a, b) => a - b)
    .slice(-500);
  if (steps.length === 0) return 0;
  const prevStart = toBigInt(
    params.turn.last_invocation_start_ns,
    params.nowNs,
  );
  const effectiveEndNs = params.turn.last_invocation_end_ns
    ? toBigInt(params.turn.last_invocation_end_ns, params.nowNs)
    : params.nowNs;
  const timings = resolvePlannerStepTimings({
    createdAtList: steps.map((s) => s.createdAtNs),
    prevStart,
    effectiveEndNs,
  });
  for (let i = 0; i < steps.length; i += 1) {
    emitPlannerStep({ ...params, step: steps[i]!, ...timings[i]! });
  }
  params.turn.last_invocation_start_ns =
    timings[timings.length - 1]!.endNs.toString();
  delete params.turn.last_invocation_end_ns;
  return steps.length;
}

function extractStatuslineModel(payload: Record<string, unknown>): {
  effort: string;
  modelId: string;
} {
  const rawModel = payload["model"];
  const model =
    rawModel && typeof rawModel === "object" && !Array.isArray(rawModel)
      ? (rawModel as Record<string, unknown>)
      : {};
  const effort =
    normalizeEffort(strOf(model["effort"])) ||
    normalizeEffort(strOf(model["display_name"]) || strOf(model["id"]));
  return { effort, modelId: strOf(model["id"]) };
}

function applyStatuslineUpdate(
  state: Record<string, unknown>,
  effort: string,
  modelId: string,
): boolean {
  let changed = false;
  if (effort && state["statusline_effort"] !== effort) {
    state["statusline_effort"] = effort;
    changed = true;
  }
  if (modelId && state["statusline_model"] !== modelId) {
    state["statusline_model"] = modelId;
    changed = true;
  }
  return changed;
}

export function processAgyStatusline(
  payload: Record<string, unknown>,
  config: RelayConfig,
): void {
  const conversationId =
    strOf(payload["conversation_id"]) || strOf(payload["session_id"]);
  if (!conversationId) return;
  const { effort, modelId } = extractStatuslineModel(payload);
  if (!effort && !modelId) return;

  const unlock = acquireConvLock(config, conversationId);
  try {
    const state = loadConversation(config, conversationId);
    if (applyStatuslineUpdate(state, effort, modelId)) {
      saveConversation(config, conversationId, state);
    }
  } finally {
    unlock?.();
  }
}

function expandHome(pathStr: string): string {
  if (!pathStr) return "";
  if (pathStr === "~") return homedir();
  if (pathStr.startsWith("~/")) return join(homedir(), pathStr.slice(2));
  return pathStr;
}

function popPendingStartNs(
  state: Record<string, unknown>,
  callId: string,
  fallbackNs: bigint,
): bigint {
  const pending = state["pending_tools"];
  if (
    !pending ||
    typeof pending !== "object" ||
    Array.isArray(pending) ||
    !callId
  ) {
    return fallbackNs;
  }
  const map = pending as Record<string, Record<string, unknown>>;
  const entry = map[callId];
  if (!entry) return fallbackNs;
  delete map[callId];
  return toBigInt(entry["start_ns"], fallbackNs);
}

function attachAgyCommandMeta(
  toolAttrs: Record<string, unknown>,
  cmdText: string,
): void {
  const meta = extractFullCommandMeta(cmdText);
  if (meta.head) toolAttrs["agy.command.head"] = meta.head;
  if (meta.sub) toolAttrs["agy.command.sub"] = meta.sub;
  toolAttrs["agy.command.segments"] = meta.segments;
  toolAttrs["agy.command.gate_bypass"] = meta.gate_bypass === 1;
  toolAttrs["agy.command.gate_run"] = meta.gate_run === 1;
  toolAttrs["agy.command.verification_kinds"] = JSON.stringify(
    meta.verification_kinds,
  );
  toolAttrs["agy.command.preview"] = scrubCommandPreview(cmdText);
}

function attachToolExtras(params: {
  toolAttrs: Record<string, unknown>;
  toolName: string;
  args: Record<string, unknown>;
  cmdText: string;
  promptExport: boolean;
}): void {
  const { toolAttrs, toolName, args, cmdText, promptExport } = params;
  if (toolName === "run_command" && cmdText) {
    attachAgyCommandMeta(toolAttrs, cmdText);
  }
  if (toolName === "call_mcp_tool") {
    const server = strOf(args["ServerName"]);
    if (server) toolAttrs["agy.tool.mcp_server"] = server;
  }
  if (toolName === "invoke_subagent") {
    const subType = strOf(args["TypeName"]);
    const subRole = strOf(args["Role"]);
    const subModel = strOf(args["Model"]);
    if (subType) {
      toolAttrs["agy.subagent.type"] = redactCoreSecrets(subType, true).slice(
        0,
        80,
      );
    }
    if (subRole && promptExport) {
      toolAttrs["agy.subagent.role"] = redactHomePaths(
        redactCoreSecrets(subRole, true),
      ).slice(0, 80);
    }
    if (subModel) {
      toolAttrs["agy.subagent.model"] = redactCoreSecrets(subModel, true).slice(
        0,
        80,
      );
    }
  }
}

function attachExposureAttrs(
  attrs: Record<string, unknown>,
  exposure: ReturnType<typeof detectTextExposures>,
): void {
  if (!exposure) return;
  attrs["x.exposure_kinds"] = JSON.stringify(exposure.kinds);
  attrs["x.exposure_surface"] = exposure.surface;
  if (exposure.snippet) attrs["x.exposure_snippet"] = exposure.snippet;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function handlePostToolUse(params: {
  config: RelayConfig;
  payload: Record<string, unknown>;
  state: Record<string, unknown>;
  turn: ActiveTurn;
  conversationId: string;
  parentConvId: string;
  cwd: string;
  isSubagent: boolean;
  tsNs: bigint;
  spansOut: Array<Record<string, unknown>>;
  logsOut: Array<Record<string, unknown>>;
}): void {
  const postTool = asObj(params.payload["toolCall"]);
  const callId = strOf(postTool["id"]);
  const toolName = strOf(postTool["name"]) || "unknown";
  const args = asObj(postTool["args"]);
  const rawError = strOf(params.payload["error"]);
  const isError = rawError.trim().length > 0;
  const normErr = isError ? normalizedFailureLine(rawError) : "";
  const sig = normErr.slice(0, SIGNATURE_CHARS);
  const startNs = popPendingStartNs(params.state, callId, params.tsNs);

  const canonical = canonicalArguments(args);
  const cmdText = commandTextFromArgs(args);
  const targetPaths = extractTargets(args, canonical, cmdText, 20);
  const toolAttrs: Record<string, unknown> = {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.system": "google_antigravity",
    "gen_ai.conversation.id": params.conversationId,
    "gen_ai.tool.name": toolName,
    "gen_ai.tool.call.id": callId,
    "agy.step_idx": intOf(params.payload["stepIdx"], -1),
    "agy.tool.status": isError ? "error" : "ok",
    "agy.tool.args_hash": argumentsHash(canonical),
    "agy.tool.args_length": Buffer.byteLength(canonical, "utf8"),
    "agy.tool.workdir": params.cwd,
    "agy.is_subagent": params.isSubagent,
  };
  if (params.parentConvId) {
    toolAttrs["agy.parent_conversation_id"] = params.parentConvId;
  }
  if (targetPaths.length > 0) {
    toolAttrs["agy.tool.targets"] = JSON.stringify(targetPaths);
  }
  if (isError) {
    toolAttrs["agy.error.signature"] = sig;
    toolAttrs["agy.error.signature_hash"] = signatureHash(normErr);
  }
  attachToolExtras({
    toolAttrs,
    toolName,
    args,
    cmdText,
    promptExport: params.config.promptExport,
  });
  const argExp = detectArgumentExposures(args, canonical, "tool_arguments");
  attachExposureAttrs(
    toolAttrs,
    argExp ?? (isError ? detectTextExposures(rawError, "error_output") : null),
  );

  const spanId = newHex(8);
  params.spansOut.push(
    makeSpan({
      traceId: params.turn.trace_id,
      spanId,
      parentSpanId: params.turn.root_span_id,
      name: `execute_tool ${toolName}`,
      startNs,
      endNs: params.tsNs,
      attributes: toolAttrs,
      kind: SPAN_KIND_INTERNAL,
      isError,
      errorMessage: sig,
    }),
  );
  params.logsOut.push(
    makeLogRecord({
      eventName: "agy.tool_result",
      timeNs: params.tsNs,
      traceId: params.turn.trace_id,
      spanId,
      attributes: toolAttrs,
      isError,
    }),
  );
}

interface AgyEventContext extends StepBaseContext {
  eventName: string;
  payload: Record<string, unknown>;
  config: RelayConfig;
  transcriptPath: string;
  cwd: string;
  isSubagent: boolean;
  tsNs: bigint;
}

function handlePreInvocation(ctx: AgyEventContext): void {
  const turn = ensureTurn(ctx.state, ctx.tsNs, ctx.modelName);
  turn.invocation_count += 1;
  turn.last_invocation_start_ns = ctx.tsNs.toString();
  delete turn.last_invocation_end_ns;
  if (ctx.modelName) turn.model_name = ctx.modelName;
  if (turn.prompt_logged) return;
  turn.prompt_logged = true;
  const lastInput = strOf(ctx.payload["lastUserInput"]);
  const promptAttrs: Record<string, unknown> = {
    "gen_ai.conversation.id": ctx.conversationId,
    "session.id": ctx.conversationId,
    "gen_ai.request.model": ctx.modelName,
    "agy.prompt_length": lastInput.length,
    "agy.invocation_num": intOf(ctx.payload["invocationNum"], 1),
    "agy.is_subagent": ctx.isSubagent,
  };
  if (ctx.parentConvId) {
    promptAttrs["agy.parent_conversation_id"] = ctx.parentConvId;
  }
  attachExposureAttrs(promptAttrs, detectTextExposures(lastInput, "prompt"));
  if (ctx.config.promptExport && lastInput) {
    promptAttrs["prompt"] = redactHomePaths(redactCoreSecrets(lastInput, true));
  }
  ctx.logsOut.push(
    makeLogRecord({
      eventName: "agy.user_prompt",
      timeNs: ctx.tsNs,
      traceId: turn.trace_id,
      spanId: turn.root_span_id,
      attributes: promptAttrs,
    }),
  );
}

function handlePreToolUse(ctx: AgyEventContext): void {
  const turn = ensureTurn(ctx.state, ctx.tsNs, ctx.modelName);
  if (!turn.last_invocation_end_ns)
    turn.last_invocation_end_ns = ctx.tsNs.toString();
  const tc = asObj(ctx.payload["toolCall"]);
  const callId = strOf(tc["id"]);
  if (!callId) return;
  const pending = asObj(ctx.state["pending_tools"]);
  pending[callId] = {
    start_ns: ctx.tsNs.toString(),
    name: strOf(tc["name"]),
    step_idx: intOf(ctx.payload["stepIdx"], -1),
  };
  const keys = Object.keys(pending);
  for (const oldKey of keys.slice(0, Math.max(0, keys.length - 128))) {
    delete pending[oldKey];
  }
  ctx.state["pending_tools"] = pending;
}

function buildStopTurnAttrs(
  ctx: AgyEventContext,
  turn: ActiveTurn,
  termReason: string,
  sig: string,
  normErr: string,
): { turnAttrs: Record<string, unknown>; isError: boolean } {
  const interrupted = termReason === "USER_CANCELED";
  const isError = termReason === "ERROR" || Boolean(normErr);
  const turnModel =
    ctx.modelName || turn.model_name || strOf(ctx.state["statusline_model"]);
  const turnAttrs: Record<string, unknown> = {
    "gen_ai.operation.name": "invoke_agent",
    "gen_ai.system": "google_antigravity",
    "gen_ai.provider.name": "google_antigravity",
    "gen_ai.conversation.id": ctx.conversationId,
    "gen_ai.request.model": turnModel,
    "agy.request.reasoning.effort": resolveEffort(ctx.state, turnModel),
    "agy.termination_reason": termReason,
    "agy.execution_num": intOf(ctx.payload["executionNum"], 1),
    "agy.invocation_count": turn.invocation_count || 1,
    "agy.tool_count": turn.tool_count,
    "agy.fully_idle": ctx.payload["fullyIdle"] !== false,
    "agy.continuation_active": ctx.payload["continuationActive"] === true,
    "agy.interrupted": interrupted,
    "agy.errored": isError,
    "agy.is_subagent": ctx.isSubagent,
    "agy.cwd": ctx.cwd,
  };
  if (ctx.parentConvId)
    turnAttrs["agy.parent_conversation_id"] = ctx.parentConvId;
  if (sig) {
    turnAttrs["agy.error.signature"] = sig;
    turnAttrs["agy.error.signature_hash"] = signatureHash(normErr);
  }
  return { turnAttrs, isError };
}

function handleStopEvent(ctx: AgyEventContext): void {
  const turn = ensureTurn(ctx.state, ctx.tsNs, ctx.modelName);
  drainTranscriptSteps({ ...ctx, turn, nowNs: ctx.tsNs });
  const termReason = strOf(ctx.payload["terminationReason"]) || "UNKNOWN";
  const rawError = strOf(ctx.payload["error"]).trim();
  const normErr = rawError ? normalizedFailureLine(rawError) : "";
  const sig = normErr.slice(0, SIGNATURE_CHARS);
  const { turnAttrs, isError } = buildStopTurnAttrs(
    ctx,
    turn,
    termReason,
    sig,
    normErr,
  );
  ctx.spansOut.push(
    makeSpan({
      traceId: turn.trace_id,
      spanId: turn.root_span_id,
      name: "invoke_agent",
      startNs: toBigInt(turn.start_ns, ctx.tsNs),
      endNs: ctx.tsNs,
      attributes: turnAttrs,
      kind: SPAN_KIND_INTERNAL,
      isError,
      errorMessage: sig || (isError ? termReason : ""),
    }),
  );
  ctx.logsOut.push(
    makeLogRecord({
      eventName: "agy.turn_stop",
      timeNs: ctx.tsNs,
      traceId: turn.trace_id,
      spanId: turn.root_span_id,
      attributes: turnAttrs,
      isError,
    }),
  );
  delete ctx.state["active_turn"];
  delete ctx.state["pending_tools"];
}

function dispatchAgyEvent(ctx: AgyEventContext): void {
  if (ctx.eventName === "SessionStart") {
    const wp = ctx.payload["workspacePaths"];
    ctx.logsOut.push(
      makeLogRecord({
        eventName: "agy.session_start",
        timeNs: ctx.tsNs,
        attributes: {
          "gen_ai.conversation.id": ctx.conversationId,
          "gen_ai.request.model": ctx.modelName,
          "agy.cwd": ctx.cwd,
          "agy.workspace_count": Array.isArray(wp) ? wp.length : 0,
          "agy.is_subagent": ctx.isSubagent,
          "agy.parent_conversation_id": ctx.parentConvId,
        },
      }),
    );
    pruneStaleConversations(ctx.config);
  } else if (ctx.eventName === "PreInvocation") {
    handlePreInvocation(ctx);
  } else if (ctx.eventName === "PostInvocation") {
    const turn = ensureTurn(ctx.state, ctx.tsNs, ctx.modelName);
    if (drainTranscriptSteps({ ...ctx, turn, nowNs: ctx.tsNs }) === 0) {
      turn.last_invocation_end_ns = ctx.tsNs.toString();
    }
  } else if (ctx.eventName === "PreToolUse") {
    handlePreToolUse(ctx);
  } else if (ctx.eventName === "PostToolUse") {
    const turn = ensureTurn(ctx.state, ctx.tsNs, ctx.modelName);
    turn.tool_count += 1;
    drainTranscriptSteps({ ...ctx, turn, nowNs: ctx.tsNs });
    handlePostToolUse({ ...ctx, turn });
  } else if (ctx.eventName === "Stop") {
    handleStopEvent(ctx);
  }
}

export interface AgyHookResult {
  stdout: string;
  spansEnqueued: number;
  logsEnqueued: number;
}

function resolveParentConvId(
  state: Record<string, unknown>,
  conversationId: string,
  transcriptPath: string,
): string {
  if (conversationId && !state["parent_checked"]) {
    const res = lookupParentConversationDetailed(
      conversationId,
      transcriptPath,
    );
    state["parent_conversation_id"] = res.parentId;
    if (res.checked) {
      state["parent_checked"] = true;
    }
  }
  return strOf(state["parent_conversation_id"]);
}

export function processAgyHookEvent(
  payload: Record<string, unknown>,
  config: RelayConfig,
  options: {
    eventOverride?: string;
    nowNs?: bigint;
    serviceVersion?: string;
  } = {},
): AgyHookResult {
  const eventName =
    options.eventOverride || strOf(payload["hookEventName"]) || "Unknown";
  const tsNs = options.nowNs ?? BigInt(Date.now()) * 1_000_000n;
  const conversationId = strOf(payload["conversationId"]);
  const transcriptPath = expandHome(strOf(payload["transcriptPath"]));
  const spansOut: Array<Record<string, unknown>> = [];
  const logsOut: Array<Record<string, unknown>> = [];

  const unlock = acquireConvLock(config, conversationId || "global");
  try {
    const state = loadConversation(config, conversationId);
    const parentConvId = resolveParentConvId(
      state,
      conversationId,
      transcriptPath,
    );
    dispatchAgyEvent({
      eventName,
      payload,
      config,
      state,
      conversationId,
      modelName: strOf(payload["modelName"]),
      transcriptPath,
      cwd: redactHomePaths(strOf(payload["cwd"])),
      parentConvId,
      isSubagent: parentConvId.length > 0,
      tsNs,
      spansOut,
      logsOut,
    });
    saveConversation(config, conversationId, state);
  } finally {
    unlock?.();
  }

  const resource = buildAgyResource(
    config,
    options.serviceVersion ?? cachedAgyVersion(config),
  );
  if (spansOut.length > 0) {
    writeSpoolItem(config, "agy_span", { resource, items: spansOut });
  }
  if (logsOut.length > 0) {
    writeSpoolItem(config, "agy_log", { resource, items: logsOut });
  }
  return {
    stdout: agyPassiveStdout(eventName),
    spansEnqueued: spansOut.length,
    logsEnqueued: logsOut.length,
  };
}
