/**
 * Host hook capture for Claude Code (`PreToolUse`, `PostToolUseFailure`,
 * `UserPromptSubmit`, `Stop`, `StopFailure`, `SubagentStart`, `PreCompact`).
 *
 * Strictly drops raw `content`, `file_text`, `old_string`, `new_string`,
 * `tool_response`, raw `tool_input`, and raw prompts (unless `promptExport`).
 * Leaves full `command_shape` / `verification_kinds` / `gate_bypass` parsing
 * to the Telemetry Gateway (via scrubbed `command_preview`).
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { HOOK_EVENT_SCHEMA } from "../../protocol/canonical";
import type { RelayConfig } from "../../protocol/config";
import { redactHomePaths } from "../../protocol/redact";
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
  sha256Hex,
  SIGNATURE_CHARS,
  signatureHash,
} from "../../protocol/metadata";
import { atomicWriteFile } from "../spool";

const TURN_STALE_MS = 6 * 3600 * 1000;
const SHORT_TOKEN_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const ERROR_CLASS_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const TRAILING_WRAP_RE = /[ \t\r\n`'"*_)\]}>~]+$/;
const LATENCY_KEYS = [
  "latency_ms",
  "duration_ms",
  "elapsed_ms",
  "hook_latency_ms",
  "hook_duration_ms",
  "latencyMs",
  "durationMs",
] as const;

export type HookRecord = Record<string, unknown>;

function textOf(envelope: Record<string, unknown>, key: string): string {
  const val = envelope[key];
  return typeof val === "string" ? val : "";
}

export function validateSessionId(envelope: Record<string, unknown>): string {
  const sessionId = textOf(envelope, "session_id");
  if (!sessionId) throw new Error("session_id is required");
  for (let i = 0; i < sessionId.length; i += 1) {
    const code = sessionId.charCodeAt(i);
    if (code < 32 || code === 127) {
      throw new Error("session_id contains control characters");
    }
  }
  return sessionId;
}

export function shortToken(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.trim();
  if (!cleaned) return "";
  return SHORT_TOKEN_RE.test(cleaned) ? cleaned : fallback;
}

export function makeHookRecord(params: {
  producer: string;
  sessionId: string;
  eventType: string;
  occurredAt: string;
  key: string;
  attrs: Record<string, unknown>;
}): HookRecord {
  const digest = sha256Hex(
    [
      params.producer,
      params.sessionId,
      params.eventType,
      params.occurredAt,
      params.key,
    ].join("\0"),
  );
  return {
    schema: HOOK_EVENT_SCHEMA,
    event_id: digest,
    producer: params.producer,
    session_id: params.sessionId,
    event_type: params.eventType,
    occurred_at: params.occurredAt,
    attrs: params.attrs,
  };
}

function workdirFromArgs(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const obj = args as Record<string, unknown>;
  const wd = obj["workdir"] ?? obj["cwd"];
  return typeof wd === "string" ? wd : "";
}

export function deriveToolCallAttrs(
  envelope: Record<string, unknown>,
): Record<string, unknown> {
  const args = envelope["tool_input"] ?? {};
  const canonical = canonicalArguments(args);
  const command = commandTextFromArgs(args);
  const attrs: Record<string, unknown> = {
    tool_use_id: textOf(envelope, "tool_use_id"),
    tool_name: textOf(envelope, "tool_name"),
    arguments_hash: argumentsHash(canonical),
    arguments_length: Buffer.byteLength(canonical, "utf8"),
    targets: extractTargets(args, canonical, command),
    workdir: redactHomePaths(workdirFromArgs(args) || textOf(envelope, "cwd")),
  };
  if (command) {
    const meta = extractFullCommandMeta(command);
    attrs["command_head"] = meta.head;
    attrs["command_sub"] = meta.sub;
    attrs["segments"] = meta.segments;
    attrs["verification_kinds"] = meta.verification_kinds;
    attrs["gate_run"] = meta.gate_run;
    attrs["gate_bypass"] = meta.gate_bypass;
    attrs["command_preview"] = scrubCommandPreview(command);
  }
  const exposure = detectArgumentExposures(args, canonical, "tool_arguments");
  if (exposure) {
    attrs["exposure_kinds"] = exposure.kinds;
    attrs["exposure_surface"] = exposure.surface;
    if (exposure.snippet) attrs["exposure_snippet"] = exposure.snippet;
  }
  return attrs;
}

export function deriveToolFailureAttrs(
  envelope: Record<string, unknown>,
): Record<string, unknown> {
  const rawError = textOf(envelope, "error");
  const line = normalizedFailureLine(rawError);
  const attrs: Record<string, unknown> = {
    tool_use_id: textOf(envelope, "tool_use_id"),
    tool_name: textOf(envelope, "tool_name"),
    failure_signature: line.slice(0, SIGNATURE_CHARS),
    failure_signature_hash: signatureHash(line),
    interrupted: envelope["is_interrupt"] === true ? 1 : 0,
  };
  const exitCode = envelope["exit_code"];
  if (typeof exitCode === "number" && Number.isFinite(exitCode)) {
    attrs["exit_code"] = exitCode;
  }
  const exposure = detectTextExposures(rawError, "error_output");
  if (exposure) {
    attrs["exposure_kinds"] = exposure.kinds;
    attrs["exposure_surface"] = exposure.surface;
    if (exposure.snippet) attrs["exposure_snippet"] = exposure.snippet;
  }
  return attrs;
}

function turnStatePath(
  stateDir: string,
  producer: string,
  sessionId: string,
): string {
  const digest = sha256Hex(`${producer}\0${sessionId}`).slice(0, 32);
  return join(stateDir, "turn-state", `${digest}.turn`);
}

function isTurnOpen(
  stateDir: string,
  producer: string,
  sessionId: string,
  nowMs: number,
): number {
  const path = turnStatePath(stateDir, producer, sessionId);
  try {
    const st = statSync(path);
    return nowMs - st.mtimeMs < TURN_STALE_MS ? 1 : 0;
  } catch {
    return 0;
  }
}

function markTurnOpen(
  stateDir: string,
  producer: string,
  sessionId: string,
  promptId: string,
  occurredAt: string,
): void {
  const dir = join(stateDir, "turn-state");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteFile(
    turnStatePath(stateDir, producer, sessionId),
    `${JSON.stringify({ prompt_id: promptId, opened_at: occurredAt })}\n`,
  );
}

function markTurnClosed(
  stateDir: string,
  producer: string,
  sessionId: string,
): void {
  try {
    unlinkSync(turnStatePath(stateDir, producer, sessionId));
  } catch {
    // ignore missing marker
  }
}

interface MessageSnapshot {
  model: string;
  reasoningTokens: number;
  stopReason: string;
  textChars: number;
  thinkingChars: number;
  lastTextQuestion: boolean | null;
}

export interface ClaudeTurnMetrics {
  reasoning_tokens: number;
  response_model: string;
  stop_reason: string;
  assistant_text_chars: number;
  thinking_chars: number;
  ends_with_question: number;
  assistant_messages: number;
}

function isPromptEntry(
  entry: Record<string, unknown>,
  promptId: string,
): boolean {
  if (entry["type"] !== "user" || entry["isMeta"] || entry["isSidechain"]) {
    return false;
  }
  if (promptId) return entry["promptId"] === promptId;
  const msg = entry["message"];
  return (
    msg !== null &&
    typeof msg === "object" &&
    !Array.isArray(msg) &&
    typeof (msg as Record<string, unknown>)["content"] === "string" &&
    !("toolUseResult" in entry)
  );
}

function blockThinkingChars(obj: Record<string, unknown>): number {
  if (typeof obj["thinking"] === "string") return obj["thinking"].length;
  return typeof obj["text"] === "string" ? obj["text"].length : 0;
}

function accumulateContentBlock(
  block: unknown,
  acc: {
    textChars: number;
    thinkingChars: number;
    lastQuestion: boolean | null;
  },
): void {
  const obj = asObject(block);
  if (!obj) return;
  if (obj["type"] === "text" && typeof obj["text"] === "string") {
    acc.textChars += obj["text"].length;
    const cleaned = obj["text"].replace(TRAILING_WRAP_RE, "");
    if (cleaned) acc.lastQuestion = cleaned.endsWith("?");
  } else if (obj["type"] === "thinking") {
    acc.thinkingChars += blockThinkingChars(obj);
  }
}

function contentMetrics(content: unknown): {
  textChars: number;
  thinkingChars: number;
  lastQuestion: boolean | null;
} {
  if (typeof content === "string") {
    const cleaned = content.replace(TRAILING_WRAP_RE, "");
    return {
      textChars: content.length,
      thinkingChars: 0,
      lastQuestion: cleaned ? cleaned.endsWith("?") : null,
    };
  }
  const acc = {
    textChars: 0,
    thinkingChars: 0,
    lastQuestion: null as boolean | null,
  };
  if (Array.isArray(content)) {
    for (const block of content) accumulateContentBlock(block, acc);
  }
  return acc;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractReasoningTokens(msg: Record<string, unknown>): number {
  const usage = asObject(msg["usage"]);
  const details = asObject(usage?.["output_tokens_details"]);
  const raw = details?.["thinking_tokens"];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
}

function parseAssistantEntry(
  entry: Record<string, unknown>,
): [string, MessageSnapshot] | null {
  if (entry["type"] !== "assistant" || entry["isSidechain"]) return null;
  const m = asObject(entry["message"]);
  if (!m) return null;
  const cm = contentMetrics(m["content"]);
  const key = String(m["id"] ?? entry["uuid"] ?? "");
  return [
    key,
    {
      model: typeof m["model"] === "string" ? m["model"] : "",
      reasoningTokens: extractReasoningTokens(m),
      stopReason: shortToken(m["stop_reason"]),
      textChars: cm.textChars,
      thinkingChars: cm.thinkingChars,
      lastTextQuestion: cm.lastQuestion,
    },
  ];
}

function mergeSnapshot(
  turn: Map<string, MessageSnapshot>,
  key: string,
  incoming: MessageSnapshot,
): void {
  const existing = turn.get(key);
  if (!existing) {
    turn.set(key, { ...incoming });
    return;
  }
  if (incoming.model) existing.model = incoming.model;
  existing.reasoningTokens = incoming.reasoningTokens;
  if (incoming.stopReason) existing.stopReason = incoming.stopReason;
  existing.textChars += incoming.textChars;
  existing.thinkingChars += incoming.thinkingChars;
  if (incoming.lastTextQuestion !== null) {
    existing.lastTextQuestion = incoming.lastTextQuestion;
  }
}

function summarizeSnapshots(
  target: Map<string, MessageSnapshot>,
): ClaudeTurnMetrics {
  const all = Array.from(target.values());
  const real = all.filter((snap) => snap.model !== "<synthetic>");
  const models = real.map((s) => s.model).filter(Boolean);
  const stops = real.map((s) => s.stopReason).filter(Boolean);
  const questions = real
    .map((s) => s.lastTextQuestion)
    .filter((q): q is boolean => q !== null);
  return {
    reasoning_tokens: all.reduce((sum, s) => sum + s.reasoningTokens, 0),
    response_model: models[models.length - 1] ?? "",
    stop_reason: stops[stops.length - 1] ?? "",
    assistant_text_chars: real.reduce((sum, s) => sum + s.textChars, 0),
    thinking_chars: real.reduce((sum, s) => sum + s.thinkingChars, 0),
    ends_with_question:
      questions.length > 0 && questions[questions.length - 1] ? 1 : 0,
    assistant_messages: real.length,
  };
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  if (!line.trim()) return null;
  try {
    return asObject(JSON.parse(line));
  } catch {
    return null;
  }
}

function stepTranscriptLine(
  rec: Record<string, unknown>,
  promptId: string,
  state: {
    byPrompt: Map<string, MessageSnapshot> | null;
    closed: boolean;
    sinceLast: Map<string, MessageSnapshot>;
  },
): void {
  let started = false;
  if (state.byPrompt === null && promptId && isPromptEntry(rec, promptId)) {
    state.byPrompt = new Map();
    started = true;
  }
  if (isPromptEntry(rec, "")) {
    state.sinceLast = new Map();
    if (!started && state.byPrompt !== null) state.closed = true;
  }
  const parsed = parseAssistantEntry(rec);
  if (!parsed) return;
  mergeSnapshot(state.sinceLast, parsed[0], parsed[1]);
  if (state.byPrompt !== null && !state.closed) {
    mergeSnapshot(state.byPrompt, parsed[0], parsed[1]);
  }
}

export function readClaudeTranscriptMetrics(
  transcriptPath: string,
  promptId: string,
): ClaudeTurnMetrics {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return summarizeSnapshots(new Map());
  }
  let text: string;
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return summarizeSnapshots(new Map());
  }
  const state = {
    byPrompt: null as Map<string, MessageSnapshot> | null,
    closed: false,
    sinceLast: new Map<string, MessageSnapshot>(),
  };
  for (const line of text.split(/\r?\n/)) {
    const rec = parseJsonLine(line);
    if (rec) stepTranscriptLine(rec, promptId, state);
  }
  return summarizeSnapshots(state.byPrompt ?? state.sinceLast);
}

function nonNegMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 1000) / 1000;
}

function latencyFromMap(obj: Record<string, unknown> | null): number | null {
  if (!obj) return null;
  for (const key of LATENCY_KEYS) {
    const val = nonNegMs(obj[key]);
    if (val !== null) return val;
  }
  return null;
}

function extractLatencyMs(envelope: Record<string, unknown>): number | null {
  const direct = latencyFromMap(envelope);
  if (direct !== null) return direct;
  const timing = asObject(envelope["timing"]);
  const nested = latencyFromMap(timing);
  if (nested !== null) return nested;
  if (!timing) return null;
  const start = nonNegMs(timing["start_ms"]);
  const end = nonNegMs(timing["end_ms"]);
  if (start !== null && end !== null && end >= start) {
    return Math.round((end - start) * 1000) / 1000;
  }
  return null;
}

function extractErrorClass(envelope: Record<string, unknown>): string {
  let err = envelope["error"];
  if (err && typeof err === "object" && !Array.isArray(err)) {
    err = (err as Record<string, unknown>)["type"];
  }
  return typeof err === "string" && ERROR_CLASS_RE.test(err) ? err : "unknown";
}

function handleUserPrompt(
  sessionId: string,
  envelope: Record<string, unknown>,
  config: RelayConfig,
  occurredAt: string,
  nowMs: number,
): HookRecord {
  const promptId =
    textOf(envelope, "prompt_id") ||
    sha256Hex(`claude-code\0${sessionId}\0${occurredAt}`).slice(0, 16);
  const rawPrompt = textOf(envelope, "prompt");
  const attrs: Record<string, unknown> = {
    prompt_id: promptId,
    prompt_length: rawPrompt.length,
    turn_open: isTurnOpen(config.stateDir, "claude-code", sessionId, nowMs),
  };
  const exposure = detectTextExposures(rawPrompt, "prompt");
  if (exposure) {
    attrs["exposure_kinds"] = exposure.kinds;
    attrs["exposure_surface"] = exposure.surface;
    if (exposure.snippet) attrs["exposure_snippet"] = exposure.snippet;
  }
  markTurnOpen(config.stateDir, "claude-code", sessionId, promptId, occurredAt);
  return makeHookRecord({
    producer: "claude-code",
    sessionId,
    eventType: "prompt_submitted",
    occurredAt,
    key: promptId,
    attrs,
  });
}

function handleTurnStop(
  sessionId: string,
  envelope: Record<string, unknown>,
  occurredAt: string,
): HookRecord {
  const promptId = textOf(envelope, "prompt_id");
  const metrics = readClaudeTranscriptMetrics(
    textOf(envelope, "transcript_path"),
    promptId,
  );
  const attrs: Record<string, unknown> = {
    prompt_id: promptId,
    ...metrics,
  };
  const latency = extractLatencyMs(envelope);
  if (latency !== null) attrs["latency_ms"] = latency;
  return makeHookRecord({
    producer: "claude-code",
    sessionId,
    eventType: "turn_stop",
    occurredAt,
    key: promptId,
    attrs,
  });
}

function normalizeClaudeLifecycle(
  event: string,
  sessionId: string,
  envelope: Record<string, unknown>,
  occurredAt: string,
): HookRecord | null {
  if (event === "Stop") return handleTurnStop(sessionId, envelope, occurredAt);
  if (event === "StopFailure") {
    const promptId = textOf(envelope, "prompt_id");
    return makeHookRecord({
      producer: "claude-code",
      sessionId,
      eventType: "turn_failure",
      occurredAt,
      key: promptId,
      attrs: { prompt_id: promptId, error_class: extractErrorClass(envelope) },
    });
  }
  if (event === "SubagentStart") {
    const agentId = textOf(envelope, "agent_id");
    return makeHookRecord({
      producer: "claude-code",
      sessionId,
      eventType: "subagent_start",
      occurredAt,
      key: agentId,
      attrs: {
        agent_id: agentId,
        agent_type: textOf(envelope, "agent_type"),
        prompt_id: textOf(envelope, "prompt_id"),
      },
    });
  }
  if (event === "PreCompact") {
    const trigger = shortToken(envelope["trigger"], "unknown");
    return makeHookRecord({
      producer: "claude-code",
      sessionId,
      eventType: "compaction",
      occurredAt,
      key: trigger,
      attrs: { trigger },
    });
  }
  return null;
}

export function normalizeClaudeHook(
  event: string,
  envelope: Record<string, unknown>,
  config: RelayConfig,
  nowMs = Date.now(),
): HookRecord[] {
  const sessionId = validateSessionId(envelope);
  const occurredAt = new Date(nowMs).toISOString();

  if (event === "UserPromptSubmit") {
    return [handleUserPrompt(sessionId, envelope, config, occurredAt, nowMs)];
  }
  if (event === "Stop" || event === "StopFailure") {
    markTurnClosed(config.stateDir, "claude-code", sessionId);
  }
  if (event === "PreToolUse") {
    return [
      makeHookRecord({
        producer: "claude-code",
        sessionId,
        eventType: "tool_call",
        occurredAt,
        key: textOf(envelope, "tool_use_id"),
        attrs: deriveToolCallAttrs(envelope),
      }),
    ];
  }
  if (event === "PostToolUseFailure") {
    return [
      makeHookRecord({
        producer: "claude-code",
        sessionId,
        eventType: "tool_failure",
        occurredAt,
        key: textOf(envelope, "tool_use_id"),
        attrs: deriveToolFailureAttrs(envelope),
      }),
    ];
  }
  const lifecycle = normalizeClaudeLifecycle(
    event,
    sessionId,
    envelope,
    occurredAt,
  );
  if (lifecycle) return [lifecycle];
  throw new Error(`unsupported claude-code hook: ${event}`);
}
